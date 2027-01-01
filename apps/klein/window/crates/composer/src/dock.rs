//! Agents and commands that outlived their turn: over the composer with their full reports, or as lines in the context card.

use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::marks::{brand_icon, model_brand};
use klein_look::motion::{EASE, FAST, eased};
use klein_look::{icon, icons, *};
use klein_model::agents::*;
use klein_model::attention::{Attention as Needs, attention_of};
use klein_model::item_words::{Tone, agent_meta, current_activity, subagent_label, subagent_state};
use klein_model::items::{Item, SubagentItem};
use klein_model::shared::ipc::provider_label;
use klein_model::time::now;
use klein_model::workgroups::{TurnBlock, group_timeline, split_turns, subagent_summary};
use klein_wire::{RunStatus, TimelineItemSubagentAgentKind as AgentKind};
use std::collections::HashSet;
use std::rc::Rc;
use std::sync::Arc;

use crate::around::*;
use crate::queue::{FIVE, ROW, section};
use crate::state::*;

/// The turns of a chat, as the thread draws them.
pub(crate) fn turns_of(tab: klein_app::TabSignals, running: Signal<bool>) -> Signal<Vec<Arc<TurnBlock>>> {
    memo(move || tab.items.with(|items| {
        let all: Vec<Item> = items.iter().cloned().collect();
        split_turns(&group_timeline(&all), running.get())
    }))
}

/// Which tasks are listed: those at work, and those that finished while they were.
#[derive(Clone, Copy)]
pub(crate) struct Tasks {
    app: App,
    /// What is listed, those at work first.
    pub visible: Signal<Vec<AgentEntry>>,
    pub any: Signal<bool>,
    dismissed: Signal<HashSet<String>>,
    clock: Signal<f64>,
}
impl Tasks {
    /// `all`: every running one, not only those that outlive their turn, as the margin has room for.
    pub fn new(app: App, tab: klein_app::TabSignals, all_live: impl Fn() -> bool + 'static) -> Tasks {
        let running = memo(move || tab.head.with(|t| t.running));
        let turns = turns_of(tab, running);
        let all = memo(move || turns.with(|t| list_agents(t)));
        let live = memo(move || if all_live() {
            all.with(|a| a.iter().filter(|e| e.item().status == RunStatus::Running).cloned().collect())
        } else {
            turns.with(|t| background_agents(t, running.get()))
        });
        let ids = |list: &Vec<AgentEntry>| list.iter().map(|e| e.item().id.clone()).collect::<Vec<_>>();
        let tracked = signal(live.with_peek(ids));
        let dismissed = signal(HashSet::<String>::new());
        effect(move || {
            let now = live.with(ids);
            untrack(|| {
                let new: Vec<String> = now.iter().filter(|id| !tracked.with(|t| t.contains(id))).cloned().collect();
                if !new.is_empty() {
                    tracked.update(|t| t.extend(new));
                }
                // One that restarted (a Klein thread was sent a follow-up) comes back.
                if now.iter().any(|id| dismissed.with(|d| d.contains(id))) {
                    dismissed.update(|d| d.retain(|id| !now.contains(id)));
                }
            });
        });
        // A new turn clears what was settled.
        let was = std::cell::Cell::new(running.peek());
        effect(move || {
            let now = running.get();
            if now && !was.replace(now) {
                let live = live.with_peek(ids);
                tracked.update(|t| t.retain(|id| live.contains(id)));
                dismissed.set(HashSet::new());
            }
            was.set(now);
        });
        let visible = memo(move || {
            let live = live.get();
            let mut settled: Vec<AgentEntry> = all.with(|all| all.iter().filter(|e| {
                let id = &e.item().id;
                e.item().status != RunStatus::Running && !live.iter().any(|l| l.item().id == *id) && tracked.with(|t| t.contains(id)) && !dismissed.with(|d| d.contains(id))
            }).cloned().collect());
            let at = |e: &AgentEntry| e.item().ended_at.unwrap_or(e.item().started_at);
            settled.sort_by(|a, b| at(b).total_cmp(&at(a)));
            live.into_iter().chain(settled).collect::<Vec<_>>()
        });
        let any = memo(move || live.with(|l| !l.is_empty()));
        let clock = signal(now());
        effect(move || if any.get() {
            clock.set(now());
            _ = every(std::time::Duration::from_secs(1), move || clock.set(now()));
        });
        Tasks { app, visible, any, dismissed, clock }
    }
    fn dismiss(self, id: &str) {
        self.dismissed.update(|d| _ = d.insert(id.to_owned()));
    }
    fn dismiss_settled(self) {
        let done: Vec<String> = self.visible.with_peek(|v| v.iter().filter(|e| e.item().status != RunStatus::Running).map(|e| e.item().id.clone()).collect());
        self.dismissed.update(|d| d.extend(done));
    }
    /// What a Klein thread among them waits for.
    fn needs(self, item: &SubagentItem) -> Option<Needs> {
        let chat = thread_of(item).filter(|_| item.status == RunStatus::Running)?.id.clone();
        self.app.tabs.with(|tabs| tabs.iter().find(|t| t.chat_id.as_ref() == Some(&chat)).and_then(|t| attention_of(t))).filter(|a| matches!(a, Needs::Approval | Needs::Question))
    }
}

fn thread_of(item: &SubagentItem) -> Option<&klein_wire::TimelineItemSubagentChat> {
    item.chat.as_ref().filter(|_| item.agent_kind == Some(AgentKind::Thread))
}
fn is_shell(item: &SubagentItem) -> bool {
    item.agent_kind == Some(AgentKind::Shell)
}
fn tone(tone: Option<Tone>) -> Color {
    match tone {
        Some(Tone::Warning) => tokens().amber,
        Some(Tone::Error) => tokens().rose,
        _ => tokens().muted,
    }
}

fn glyph(item: Signal<AgentEntry>, needs: Signal<Option<Needs>>) -> El {
    // What it shows, and only then is it drawn anew.
    let kind = memo(move || item.with(|e| {
        let item = e.item();
        match (&item.status, needs.get()) {
            (RunStatus::Running, Some(Needs::Question)) => 1,
            (RunStatus::Running, Some(_)) => 2,
            (RunStatus::Running, None) => 0,
            (RunStatus::Error, _) => 3,
            (RunStatus::Canceled, _) => 4,
            _ if thread_of(item).is_some() => 6,
            _ => 5,
        }
    }));
    row().center().size(14.0, 16.0).shrink(0.0).swap(kind, move |kind| {
        let of = |i, ink: fn() -> Color| icon(i, 14.0).color(ink);
        match kind {
            0 => orb(move || item.with(|e| current_activity(e.item()).and_then(|a| a.tool_kind).map_or(klein_kit::orb::REASONING, |k| OrbState::of_tool(k.as_str()))), false),
            1 => of(icons::MESSAGE_CIRCLE_QUESTION, || tokens().amber),
            2 => of(icons::SHIELD_QUESTION, || tokens().amber),
            3 => of(icons::X, || tokens().rose),
            4 => of(icons::CIRCLE_STOP, || tokens().muted),
            6 => item.with_peek(|e| thread_of(e.item()).and_then(|c| model_brand(c.provider.as_str(), c.model.as_deref()).and_then(|b| brand_icon(b, 14.0)).map(|e| e.title(provider_label(&c.provider).to_owned())))).unwrap_or_else(|| col().size(14.0, 14.0)),
            _ => of(icons::CHECK, || tokens().green),
        }
    })
}

fn open_chat(app: App, item: &SubagentItem) {
    if let Some(chat) = thread_of(item) {
        app.open_chat_id(&chat.id);
    }
}

/// One task: the same quiet line as in the thread, with its full report a click away.
fn dock_row(t: Tasks, around: Rc<Around>, entry: Signal<AgentEntry>, open: Signal<bool>) -> El {
    let needs = memo(move || entry.with(|e| t.needs(e.item())));
    let running = memo(move || entry.with(|e| e.item().status == RunStatus::Running));
    let task = entry.with_peek(|e| e.item().task.clone().filter(|t| !t.is_empty()));
    let label = entry.with_peek(|e| subagent_label(e.item()).to_owned());
    // Whether the line cuts it short: as wide as it would be, beside as wide as it is.
    let whole = task.as_ref().map(|t| words(t.clone(), ROW).one_line().shrink(0.0));
    let task_el = task.as_ref().map(|t| words(t.clone(), ROW).one_line().ellipsis(Ellipsis::End).min_w(0.0));
    let cut = match (task_el, whole) {
        (Some(e), Some(w)) => {
            let (e, w) = (e.measured(), w.measured());
            memo(move || w.get().0 > e.get().0 + 0.5)
        }
        _ => signal(false),
    };
    let body = memo(move || entry.with(|e| (!running.get() && subagent_summary(e.item()).is_some()) || !e.item().items.is_empty()) || cut.get());
    let shown = memo(move || open.get() && body.get());
    let line = row().align(Align::Center).radius(size::RADIUS_MD);
    let (over, key) = (line.hovered(), line.focused_by_key());
    let near = memo(move || over.get() || key.get());
    let state = memo(move || entry.with(|e| subagent_state(e.item(), needs.get())));
    let id = entry.with_peek(|e| e.item().id.clone());
    let meta = memo(move || entry.with(|e| {
        let item = e.item();
        let model = thread_of(item).map(|c| c.model.clone().unwrap_or_else(|| provider_label(&c.provider).to_owned()));
        let now = if item.status == RunStatus::Running { t.clock.get() } else { 0.0 };
        agent_meta(item, now, model.as_deref())
    }));
    let name = label.clone();
    let tip = task.clone().unwrap_or_default();
    let head = item_button(Kind::Row, move || !body.get(), move || open.update(|o| *o = !*o), |_| {
        let ink = move || if near.get() && body.get() { tokens().foreground } else { tokens().secondary };
        let words_of = row().align(Align::Center).gap(8.0).min_w(0.0).shrink(1.0)
            .opacity(move || if entry.with(|e| e.item().status == RunStatus::Canceled) { 0.6 } else { 1.0 })
            .child(row().shrink(0.0).swap(move || running.get() && needs.with(Option::is_none), move |busy| if busy { shimmer(name.clone(), ROW) } else { words(name.clone(), ROW).color(ink).one_line() }))
            .children(task_el.map(|e| e.color(ink)))
            .child(words(move || meta.get().join("  "), ROW.tabular()).color(ink).one_line().ellipsis(Ellipsis::End).max_w(320.0).min_w(0.0));
        let turned = eased(move || if shown.get() { 180.0 } else { -90.0 }, FAST, EASE);
        vec![
            glyph(entry, needs), words_of,
            row().shrink(0.0).child_if(move || state.with(Option::is_some), move || words(move || state.get().map_or_else(String::new, |s| s.0.to_owned()), ROW).color(move || tone(state.get().map(|s| s.1))).one_line()),
            icon(icons::CHEVRON_DOWN, 12.0).color(|| tokens().muted).shrink(0.0).rotate(turned).opacity(move || if body.get() && (over.get() || shown.get()) { 1.0 } else { 0.0 }),
        ]
    }).gap(10.0).min_h(30.0).pad(10.0, 4.0).grow().min_w(0.0).opacity(|| 1.0).bg(|| Color::CLEAR).expanded(shown).title(tip);
    let acts = {
        let wash = move || -> Color { let x = tokens().exact; x.foreground.mix(0.07, x.shade).into() };
        let small = |name: String, i, tip: &'static str, act: Box<dyn Fn()>| IconButton::new(name, i).size(Size::Xs).tip(tip).on_click(move || act()).el();
        let bar = row().align(Align::Center).gap(1.0).pad_each(16.0, 0.0, 4.0, 0.0).radius_each(0.0, size::RADIUS_MD, size::RADIUS_MD, 0.0)
            .bg(move || Fill::linear((0.0, 0.0), (1.0, 0.0), &[(0.0, wash().a(0.0)), (0.2, wash()), (1.0, wash())]));
        let seen = move || near.get() || needs.with(Option::is_some);
        bar.pin(None, Some(0.0), Some(0.0), Some(0.0)).opacity(eased(move || if seen() { 1.0 } else { 0.0 }, FAST, EASE))
            .children(entry.with_peek(|e| thread_of(e.item()).is_some()).then(|| {
                let of = label.clone();
                IconButton::painted("Open the thread", move |ink| icon(icons::ARROW_UP_RIGHT, 14.0).color(move || if needs.with(Option::is_some) { tokens().amber } else { ink.get() })).size(Size::Xs).tip("Open the thread")
                    .on_click(move || entry.with_peek(|e| open_chat(t.app, e.item()))).el().describe(of)
            }))
            .children(around.show_agent.clone().map(|show| small(format!("Show {label} in conversation"), icons::LOCATE, "Show in conversation", Box::new(move || entry.with_peek(|e| show(e))))))
            .child_if(move || !running.get(), {
                let label = label.clone();
                move || {
                    let id = id.clone();
                    IconButton::new(format!("Dismiss {label}"), icons::X).size(Size::Xs).tip("Dismiss").on_click(move || t.dismiss(&id)).el()
                }
            })
    };
    line.children(whole.map(|w| row().pin(Some(0.0), Some(0.0), None, None).size(0.0, 0.0).clip().click_through().semantics(|s| s.hidden = true).child(w)));
    line.bg(move || if near.get() { tokens().hover } else { Color::CLEAR }).child(head).child(acts);
    let detail = move || {
        let brief = task.clone();
        let shell = entry.with_peek(|e| is_shell(e.item()));
        let report = memo(move || if running.get() { None } else { entry.with(|e| subagent_summary(e.item()).map(|s| (s.text.to_owned(), s.from.map(str::to_owned)))) });
        let steps = memo(move || entry.with(|e| {
            let from = report.with(|r| r.as_ref().and_then(|r| r.1.clone()));
            e.item().items.iter().filter(|i| from.as_deref() != Some(i.id())).cloned().collect::<Vec<Item>>()
        }));
        let draw = around.steps.clone();
        col().gap(8.0).pad_each(34.0, 4.0, 8.0, 8.0)
            .child_if(cut, move || words(brief.clone().unwrap_or_default(), if shell { Type::new(size::TEXT_META, 21.0).mono() } else { ROW.line(21.0) }).color(|| tokens().muted).selectable())
            .child_if(move || report.with(Option::is_some), move || {
                let text: Signal<Rc<str>> = memo(move || report.with(|r| r.as_ref().map_or("", |r| r.0.as_str()).into()));
                folded(klein_prose::markdown(move || text.get(), || false, klein_prose::Look::NARRATION, klein_prose::Hooks::default()).selectable())
            })
            .children(draw.map(|draw| col().gap(6.0).swap(move || Same(steps.get()), move |s: Same| draw(s.0, running.peek()))))
    };
    col().shrink(0.0).child(line).child_if(body, move || collapse(shown, false, detail.clone()))
}

/// Steps by what they are, for `swap`: their ids and whether each still runs.
#[derive(Clone, PartialEq)]
struct Same(Vec<Item>);
impl Eq for Same {}
impl std::hash::Hash for Same {
    fn hash<H: std::hash::Hasher>(&self, h: &mut H) {
        self.0.iter().for_each(|i| i.id().hash(h));
    }
}

/// Ten lines of a long report, and the rest when asked for.
fn folded(text: El) -> El {
    const TEN: f32 = 210.0;
    let open = signal(false);
    let inner = col().child(text);
    let tall = inner.measured();
    let long = memo(move || tall.get().1 > TEN + 21.0);
    let clip = col().clip().child(inner);
    effect(move || {
        let shut = long.get() && !open.get();
        clip.max_h(if shut { Len::Px(TEN) } else { Len::Auto });
        clip.fade_edges(0.0, 0.0, if shut { 63.0 } else { 0.0 }, 0.0);
    });
    col().align(Align::Start).gap(4.0).child(clip).child_if(long, move || {
        Button::new(move || if open.get() { "Show less" } else { "Show more" }.to_owned()).size(Size::Sm).variant(Variant::Ghost).expanded(open).on_click(move || open.update(|o| *o = !*o)).el()
    })
}

fn dismiss_all(t: Tasks) -> El {
    IconButton::new("Dismiss finished background tasks", icons::X).size(Size::Xs).tip("Dismiss all").on_click(move || t.dismiss_settled()).el()
}

/// Over the composer.
pub(crate) fn dock(t: Tasks, around: Rc<Around>) -> El {
    let any = memo(move || t.visible.with(|v| !v.is_empty()));
    col().child_if(any, move || {
        let (around, opened) = (around.clone(), signal(HashSet::<String>::new()));
        col().role(Role::Group).label("Background activity").child(section(
            move || if t.any.get() { "Running" } else { "Finished" }.into(),
            move || t.visible.with(|v| dock_summary(v)).replace(" \u{b7} ", ", "),
            false,
            [row().child_if(move || !t.any.get(), move || dismiss_all(t))],
            move || {
                let around = around.clone();
                let content = col().each(t.visible, |e| e.item().id.clone(), move |entry| {
                    let id = entry.with_peek(|e| e.item().id.clone());
                    let open = signal(opened.with_peek(|o| o.contains(&id)));
                    effect(move || {
                        let on = open.get();
                        opened.update(|o| _ = if on { o.insert(id.clone()) } else { o.remove(&id) });
                    });
                    dock_row(t, around.clone(), entry, open)
                });
                let s = scroller(content, Bar::PAGE);
                let window = window_size(this_window());
                // One that is open has room to be read.
                effect(move || _ = s.el.max_h(if opened.with(HashSet::is_empty) { FIVE } else { (window.get().1 * 0.4).min(320.0) }));
                s.el
            },
        ))
    })
}

/// In the context card: what each is, and how long it has been at it. A click goes to it in the thread.
pub(crate) fn margin(t: Tasks, around: Rc<Around>) -> El {
    use crate::facts::*;
    let group = move |shell: bool, around: Rc<Around>| {
        let listed = memo(move || t.visible.with(|v| v.iter().filter(|e| is_shell(e.item()) == shell).cloned().collect::<Vec<_>>()));
        col().child_if(move || listed.with(|l| !l.is_empty()), move || {
            let around = around.clone();
            let all = move || listed.with(|l| l.len() > 1) && !t.any.get();
            col().role(Role::Group).label(if shell { "Background commands" } else { "Background activity" })
                .child(act_line(true, |_| head(if shell { "Commands" } else { "Agents" }), all, move || vec![dismiss_all(t)]))
                .each(listed, |e| e.item().id.clone(), move |entry| {
                    let needs = memo(move || entry.with(|e| t.needs(e.item())));
                    let state = memo(move || entry.with(|e| subagent_state(e.item(), needs.get())));
                    let running = memo(move || entry.with(|e| e.item().status == RunStatus::Running));
                    let parts = memo(move || entry.with(|e| agent_meta(e.item(), if running.get() { t.clock.get() } else { 0.0 }, None)));
                    let (label, task, id, thread) = entry.with_peek(|e| (subagent_label(e.item()).to_owned(), e.item().task.clone().filter(|t| !t.is_empty()), e.item().id.clone(), thread_of(e.item()).is_some()));
                    let name = task.clone().unwrap_or_else(|| label.clone());
                    let show = around.show_agent.clone();
                    let value = move || state.get().map(|s| s.0.to_owned()).unwrap_or_else(|| if running.get() { parts.with(|p| p.last().cloned()).unwrap_or_default() } else { "Done".into() });
                    let ink = move || match state.get() { Some((_, x)) => tone(Some(x)), None if running.get() => tokens().foreground, None => tokens().muted };
                    let (said, tip) = (label.clone(), [Some(label.clone()), task].into_iter().flatten().collect::<Vec<_>>().join("\n"));
                    act_line(true, move |near| fact(if shell { icons::TERMINAL } else { icons::BOT }, name, None, value, ink, near, move || if let Some(show) = &show { entry.with_peek(|e| show(e)) })
                        .describe(move || [vec!["Show in conversation".to_owned(), said.clone(), if running.get() { "Running" } else { "Done" }.to_owned()], parts.get()].concat().join(", "))
                        .title(move || [vec![tip.clone()], vec![parts.get().join(", ")]].concat().into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join("\n")),
                        move || thread || !running.get(), move || {
                            let (id, label) = (id.clone(), label.clone());
                            vec![
                                row().gap(2.0).children(thread.then(|| IconButton::new("Open the thread", icons::ARROW_UP_RIGHT).size(Size::Xs).tip("Open the thread").on_click(move || entry.with_peek(|e| open_chat(t.app, e.item()))).el().describe(label.clone())))
                                    .child_if(move || !running.get(), move || {
                                        let id = id.clone();
                                        IconButton::new(format!("Dismiss {label}"), icons::X).size(Size::Xs).tip("Dismiss").on_click(move || t.dismiss(&id)).el()
                                    }),
                            ]
                        })
                })
        })
    };
    let other = around.clone();
    col().gap(12.0).child(group(false, around)).child(group(true, other))
}
