//! The Checklist tab: the steps of the chat, which its agent ticks off and the user can edit, order, hand to another agent, or
//! start from a template or a pasted list.

use std::cell::Cell;
use std::rc::Rc;
use std::sync::Arc;

use hayai::*;
use klein_app::App;
use klein_kit::{At, Bar, Button, ConfirmDialog, CopyButton, Entry, IconButton, Menu, MenuItem, OrbState, Select, Size, TextField, Tick, Tip, Variant, checkbox, orb, beside_bars, scrollbar, underlined};
use klein_look::icons::{self, Icon};
use klein_look::marks::{brand_icon, provider_brand};
use klein_look::motion::{BASE, EASE, FAST, SLOW, eased};
use klein_look::{Type, size, tokens, words};
use klein_model::shared::checklists::{CHECKLIST_TEMPLATES, ChecklistProgress, checklist_progress, export_checklist_markdown};
use klein_model::shared::ipc::{PROVIDER_LABELS, provider_label};
use klein_model::state::on_start_page;
use klein_wire::{ChatChecklist, ChecklistOrigin, ChecklistStatus, ChecklistStep, ChecklistStepInput, ChecklistStepInputOwner, ChecklistStepPatch, ChecklistsSetInput, ProviderId, TabStatus};

use crate::parts::*;

const STATUSES: [(ChecklistStatus, &str); 5] = [
    (ChecklistStatus::Pending, "Pending"),
    (ChecklistStatus::InProgress, "In progress"),
    (ChecklistStatus::Completed, "Completed"),
    (ChecklistStatus::Blocked, "Blocked"),
    (ChecklistStatus::Skipped, "Skipped"),
];
fn status_label(status: &ChecklistStatus) -> &'static str {
    STATUSES.iter().find(|(own, _)| own == status).map_or("Pending", |(_, label)| label)
}

fn origin_label(source: &ChecklistOrigin, has_mcp: bool) -> &'static str {
    match source {
        ChecklistOrigin::Mcp => "Live MCP",
        ChecklistOrigin::Native => "Agent native",
        ChecklistOrigin::Parsed => "Synced inline",
        _ if has_mcp => "Interactive",
        _ => "Prompt-synced",
    }
}

/// "Section: step" gives a step its section.
fn step_of(raw: &str, last: Option<String>) -> Option<ChecklistStepInput> {
    let raw = raw.trim();
    if raw.is_empty() {
        return None;
    }
    let split = raw.split_once(':').filter(|(group, text)| {
        (2..=28).contains(&group.encode_utf16().count()) && text.starts_with(char::is_whitespace) && !text.trim().is_empty()
    });
    let (group, text) = match split {
        Some((group, text)) => (Some(group.trim().to_owned()), text.trim()),
        None => (last, raw),
    };
    Some(ChecklistStepInput {
        text: text.to_owned(),
        group,
        status: Some(ChecklistStatus::Pending),
        owner: Some(ChecklistStepInputOwner::User),
        ..ChecklistStepInput::default()
    })
}

#[derive(Clone)]
struct Pane {
    app: App,
    list: Signal<Option<Arc<ChatChecklist>>>,
    progress: Signal<ChecklistProgress>,
    provider: Signal<Option<ProviderId>>,
    has_mcp: Signal<bool>,
    running: Signal<bool>,
    can_send: Signal<bool>,
    new_step: Signal<String>,
    goal: Signal<String>,
    import_open: Signal<bool>,
    import: Signal<String>,
    /// The step that is being edited.
    editing: Signal<Option<String>>,
}

impl Pane {
    /// What the list is kept under at this moment: a draft becomes a chat with its first prompt.
    fn with_key(&self, act: impl FnOnce(&str)) {
        if let Some(key) = untrack(|| self.app.checklist_key()) {
            act(&key);
        }
    }
    fn add(&self) {
        let last = self.list.with_peek(|list| list.as_ref().and_then(|list| list.items.last().and_then(|step| step.group.clone())));
        if let Some(step) = step_of(&self.new_step.peek(), last) {
            self.with_key(|key| self.app.add_step(key, &step));
            self.new_step.set(String::new());
        }
    }
    fn import(&self) {
        let text = self.import.peek();
        if !text.trim().is_empty() {
            self.with_key(|key| self.app.import_checklist(key, &text, None));
            self.import.set(String::new());
            self.import_open.set(false);
        }
    }
    fn move_step(&self, id: &str, by: isize) {
        let mut ids = self.list.with_peek(|list| list.as_ref().map_or(vec![], |list| list.items.iter().map(|step| step.id.clone()).collect::<Vec<_>>()));
        let Some(from) = ids.iter().position(|own| own == id) else { return };
        let Some(to) = from.checked_add_signed(by).filter(|to| *to < ids.len()) else { return };
        ids.swap(from, to);
        self.with_key(|key| self.app.reorder_steps(key, &ids));
    }
}

pub fn checklist(app: App) -> El {
    let list = memo(move || app.active_checklist());
    let tab = app.active_tab;
    let pane = Pane {
        app,
        list,
        progress: memo(move || list.with(|list| checklist_progress(list.as_deref()))),
        provider: memo(move || tab.get().and_then(|tab| app.checklist_provider(&tab))),
        has_mcp: memo(move || tab.get().is_some_and(|tab| app.checklist_has_mcp(&tab))),
        running: memo(move || tab.with(|tab| tab.as_ref().is_some_and(|tab| tab.running))),
        can_send: memo(move || tab.with(|tab| tab.as_ref().is_some_and(|tab| on_start_page(tab) || tab.status == TabStatus::Live && !tab.ended))),
        new_step: signal(String::new()),
        goal: signal(String::new()),
        import_open: signal(false),
        import: signal(String::new()),
        editing: signal(None),
    };
    let there = memo(move || tab.with(Option::is_some));
    let some = memo(move || list.with(|list| list.as_ref().is_some_and(|list| !list.items.is_empty())));
    col().grow().min_h(0.0).each(
        move || vec![(there.get(), some.get())],
        |state| *state,
        move |state| match state.peek() {
            (false, _) => col().pad_each(EDGE, 4.0, EDGE, 24.0).child(nothing("No active chat", "Open a chat to start a checklist.")),
            (true, false) => start(&pane),
            (true, true) => steps(&pane),
        },
    )
}

fn nothing(title: &'static str, text: &'static str) -> El {
    col().align(Align::Start).gap(4.0).pad_each(0.0, 4.0, 0.0, 0.0).children([
        klein_look::icon(icons::LIST_CHECKS, 20.0).color(muted),
        words(title, Type::new(size::TEXT_TITLE, 20.0).body().weight(size::MEDIUM)).color(foreground),
        words(text, Type::UI).color(muted).max_w(386.26),
    ])
}
fn inset(e: El) -> El {
    col().pad(8.0, 0.0).child(e)
}
fn card_label<M>(text: impl Prop<String, M>) -> El {
    col().pad_each(0.0, 0.0, 0.0, 6.0).child(words(text, SMALL).color(muted))
}

/// The line a step is written in.
fn add_line(pane: &Pane, hint: &'static str, button: impl FnOnce(Signal<bool>) -> El) -> El {
    let text = pane.new_step;
    let own = pane.clone();
    let field = TextField::new(text).inline().label("Add step").hint(hint).on_submit(move |_| own.add()).el();
    let focused = field.focused();
    let blank = memo(move || text.with(|text| text.trim().is_empty()));
    let edge = eased(move || if focused.get() { tokens().exact.foreground.mix(0.24, tokens().exact.shade).into() } else { tokens().border }, FAST, EASE);
    row().min_h(40.0).align(Align::Center).pad_each(15.0, 6.0, 7.0, 6.0).radius(size::RADIUS_LG).bg(|| tokens().card).border(1.0, edge).children([
        row().shrink(0.0).pad_each(0.0, 0.0, 6.0, 0.0).child(klein_look::icon(icons::PLUS, 14.0).color(muted)),
        field.grow().min_w(0.0),
        button(blank),
    ])
}

/// With no steps yet: a sentence, then the ways to get some.
fn start(pane: &Pane) -> El {
    let (app, provider, running, goal) = (pane.app, pane.provider, pane.running, pane.goal);
    let agent = move |otherwise: &'static str| move || provider.with(|provider| provider.as_ref().map_or(otherwise, |provider| provider_label(provider)).to_owned());
    let (planner, tracker) = (agent("agent"), agent("this agent"));
    let plan = move || {
        let plan = Rc::new(move || {
            if !running.peek() {
                app.plan_checklist(&goal.peek());
                goal.set(String::new());
            }
        });
        let (enter, click) = (plan.clone(), plan);
        let label = memo(move || format!("Plan with {}", planner()));
        col().children([
            card_label(label),
            row().gap(6.0).children([
                TextField::new(goal).label(label).hint("Leave blank for the current task\u{2026}").on_submit(move |_| enter()).el().grow().min_w(0.0),
                Button::new("Plan").size(Size::Sm).variant(Variant::Primary).icon(icons::SPARKLES, 12.0).disabled(running).on_click(move || click()).el().min_h(32.0),
            ]),
        ])
    };
    let (own, list) = (pane.clone(), pane.list);
    let track = move || {
        let on = memo(move || list.with(|list| list.as_ref().is_some_and(|list| list.auto_track == Some(true))));
        let set = {
            let own = own.clone();
            move |to: bool| own.with_key(|key| app.auto_track(key, to))
        };
        let text = memo(move || format!("Always ask {} for inline progress updates", tracker()));
        let flip = set.clone();
        let tick = checkbox(move || if on.get() { Tick::On } else { Tick::Off }, || false, set).label(text);
        row().align(Align::Start).gap(10.0).on_click(move || flip(!on.peek())).skip_tab().focus_ring(false).cursor(Cursor::Hand).children([
            col().pad_each(0.0, 2.0, 0.0, 0.0).child(tick),
            words(text, SMALL.line(20.0)).typed_ui().color(secondary).shrink(1.0),
        ])
    };
    let own = pane.clone();
    let templates = col().children([
        inset(card_label("Starter templates")),
        // Their wash reaches 8 past the words of the page.
        col().children(CHECKLIST_TEMPLATES.iter().map(|template| {
            let own = own.clone();
            let (e, feel) = bare(size::ITEM_RADIUS, -2.0, move || {
                let input = ChecklistsSetInput { title: Some(template.title.to_owned()), items: template.items(), ..ChecklistsSetInput::default() };
                own.with_key(|key| app.set_checklist(key, &input));
            });
            let count = format!("{} steps", template.steps.len());
            e.min_h(32.0)
                .gap(2.0)
                .pad(8.0, 6.0)
                .align(Align::Start)
                .justify(Justify::Between)
                .label(format!("{} {count}", template.label))
                .bg(move || if feel.hover() { tokens().hover } else { Color::CLEAR })
                .children([words(template.label, ROW).color(foreground), words(count, Type::new(size::TEXT_META, 20.0)).color(muted)])
        }).collect::<Vec<_>>()),
    ]);
    let own = pane.clone();
    let manual = col().children([
        card_label("Create manually"),
        add_line(pane, "First step (or Section: Step)\u{2026}", move |blank| {
            row().shrink(0.0).pad_each(6.0, 0.0, 0.0, 0.0).child(Button::new("Add").size(Size::Sm).disabled(blank).on_click(move || own.add()).el())
        }),
    ]);
    let (draft, own) = (pane.import, pane.clone());
    let blank = memo(move || draft.with(|draft| draft.trim().is_empty()));
    let paste = col().children([
        card_label("Paste Markdown checklist"),
        TextField::area(draft, 3).mono().label("Markdown checklist").hint("- [ ] Audit existing code\n- [ ] Implement changes\n- [ ] Run tests").el(),
        row().justify(Justify::End).pad_each(0.0, 14.0, 0.0, 0.0).child(
            Button::new("Import steps").size(Size::Sm).icon(icons::UPLOAD, 12.0).disabled(blank).on_click(move || own.import()).el().min_h(32.0),
        ),
    ]);
    let has_mcp = pane.has_mcp;
    let body = col().gap(24.0).pad_each(EDGE - 8.0, 4.0, EDGE - 8.0, 24.0)
        .child(inset(nothing("Live checklist", "Your agent updates progress. You can edit or hand off steps.")))
        .child_if(pane.can_send, move || inset(plan()))
        .child_if(memo(move || !has_mcp.get()), move || inset(track()))
        .children([templates, inset(manual), inset(paste)]);
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).fill().child(body);
    col().grow().min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)])
}

trait Ui {
    fn typed_ui(self) -> Self;
}
impl Ui for El {
    fn typed_ui(self) -> El {
        use klein_look::Typed;
        self.typed(Type::UI.line(20.0))
    }
}

fn steps(pane: &Pane) -> El {
    let (list, import_open) = (pane.list, pane.import_open);
    let rows = {
        let own = pane.clone();
        let sections = move || {
            let mut out: Vec<Line> = vec![];
            list.with(|list| {
                let mut last = None;
                for (at, step) in list.iter().flat_map(|list| list.items.iter()).enumerate() {
                    if last.replace(&step.group) != Some(&step.group)
                        && let Some(group) = &step.group
                    {
                        out.push(Line::Head(at, group.clone()));
                    }
                    out.push(Line::Step(at, step.clone()));
                }
            });
            out
        };
        col().pad_each(EDGE - 8.0, 0.0, EDGE - 8.0, 16.0).each(sections, Line::key, move |line| match line.peek() {
            Line::Head(_, group) => row().pad_each(8.0, 16.0, 8.0, 4.0).child(words(group, SMALL.tracking(0.0)).color(muted)),
            Line::Step(..) => step_row(&own, memo(move || match line.get() {
                Line::Step(at, step) => (at, step),
                Line::Head(at, _) => (at, ChecklistStep::default()),
            })),
        })
    };
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).fill().child(rows);
    let own = pane.clone();
    col().grow().min_h(0.0).child(head(pane)).child_if(import_open, move || import_box(&own)).children([
        col().grow().min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)]),
        foot(pane),
    ])
}

#[derive(Clone, PartialEq)]
enum Line {
    Head(usize, String),
    Step(usize, ChecklistStep),
}
impl Line {
    fn key(&self) -> String {
        match self {
            Line::Head(at, group) => format!("head:{at}:{group}"),
            Line::Step(_, step) => format!("step:{}", step.id),
        }
    }
}

fn head(pane: &Pane) -> El {
    let (app, list, progress, provider, has_mcp, import_open) = (pane.app, pane.list, pane.progress, pane.provider, pane.has_mcp, pane.import_open);
    let renaming = signal(false);
    let title = memo(move || list.with(|list| list.as_ref().map_or(String::new(), |list| list.title.clone())));
    let named = Type::new(size::TEXT_TITLE, 28.0).weight(size::MEDIUM);
    let own = pane.clone();
    let name = row().grow().min_w(0.0).h(28.0).align(Align::Center).swap(renaming, move |on: bool| {
        if !on {
            let (e, _) = bare(0.0, 1.0, move || renaming.set(true));
            let shown = memo(move || title.with(|title| if title.is_empty() { "Checklist".to_owned() } else { title.clone() }));
            return e.w(Len::Part(1.0)).min_w(0.0).label(shown).title("Rename checklist").child(words(shown, named).color(foreground).one_line());
        }
        let draft = signal(title.peek());
        let commit = {
            let own = own.clone();
            Rc::new(move || {
                if !renaming.peek() {
                    return;
                }
                renaming.set(false);
                let wanted = draft.peek().trim().to_owned();
                if !wanted.is_empty() && wanted != title.peek() {
                    own.with_key(|key| app.title_checklist(key, &wanted));
                }
            })
        };
        let (enter, leave) = (commit.clone(), commit);
        let field = TextField::new(draft).inline().typed(named.line(27.0)).label("Checklist title").autofocus().on_submit(move |_| enter()).el();
        let was = Cell::new(false);
        field
            .on_focus(move |on| {
                if was.replace(on) && !on {
                    leave();
                }
            })
            .on_key(move |event| {
                let escape = event.down && event.key == Key::Escape;
                if escape {
                    renaming.set(false);
                }
                escape
            });
        col().w(Len::Part(1.0)).child(field.w(Len::Part(1.0))).child(row().h(1.0).bg(|| tokens().border))
    });
    let own = pane.clone();
    let clear = move || {
        let total = progress.with_peek(|progress| progress.total);
        let own = own.clone();
        ConfirmDialog::new("Clear checklist?", format!("This removes all {total} steps and their notes from this chat."), "Clear checklist", move || own.with_key(|key| app.clear_checklist(key)))
            .danger()
            .on_close(counted(app))
            .open();
    };
    let actions = row().shrink(0.0).gap(2.0).children([
        CopyButton::new("Copy checklist as Markdown", move || list.peek().map(|list| export_checklist_markdown(&list))).size(Size::Sm).el(),
        small_icon("Import Markdown checklist", icons::UPLOAD, 14.0).tip("Paste Markdown checklist").expanded(import_open).on_click(move || import_open.update(|open| *open = !*open)).el(),
        small_icon("Clear checklist", icons::TRASH2, 14.0).danger().on_click(clear).el(),
    ]);
    let counts = move || progress.with(|progress| format!("{} of {} done ({}%)", progress.done, progress.total, progress.percent));
    let origin = move || list.with(|list| list.as_ref().map_or("", |list| origin_label(&list.source, has_mcp.get())).to_owned());
    let how = move || if has_mcp.get() { "Synced via klein-checklist MCP".to_owned() } else { "Synced via prompt context & fenced blocks".to_owned() };
    let from = row().shrink(0.0).gap(6.0).align(Align::Center).title(how).children([
        row().each(move || provider.get().into_iter().collect::<Vec<_>>(), |provider| provider.as_str().to_owned(), |provider| {
            let provider = provider.peek();
            let mark = provider_brand(provider.as_str()).and_then(|brand| brand_icon(brand, 12.0));
            mark.unwrap_or_else(|| col()).color(muted).role(Role::Image).label(provider_label(&provider).to_owned())
        }),
        words(origin, Type::new(size::TEXT_META, 20.0).body()).color(muted).one_line(),
    ]);
    let part = eased(move || progress.with(|progress| progress.percent as f32 / 100.0), SLOW, EASE);
    let done = memo(move || progress.with(|progress| progress.blocked == 0 && progress.all_done));
    let track = col().semantics(|s| s.hidden = true).pad_each(0.0, 6.0, 6.0, 4.0).child(
        row().h(2.0).radius(1.0).clip().bg(|| tokens().selected).child(
            col().h(2.0).radius(1.0).w(move || Len::Part(part.get())).bg(eased(move || if done.get() { tokens().green } else { foreground() }, BASE, EASE)),
        ),
    );
    let ahead = memo(move || list.with(|list| list.as_ref().is_some_and(|list| list.version > list.agent_synced_version)));
    col().shrink(0.0).gap(4.0).pad_each(EDGE, 4.0, 14.0, 8.0).children([
        row().gap(8.0).align(Align::Center).children([name, actions]),
        row().wrap().gap(8.0).align(Align::Center).justify(Justify::Between).pad_each(0.0, 0.0, 6.0, 0.0).children([
            words(counts, SMALL).color(muted).one_line().role(Role::Status),
            from,
        ]),
        track,
    ]).child_if(ahead, || words("Edited in Klein \u{2014} changes sync to the agent on your next message.", Type::META).color(muted))
}

fn import_box(pane: &Pane) -> El {
    let (draft, open, own) = (pane.import, pane.import_open, pane.clone());
    let blank = memo(move || draft.with(|draft| draft.trim().is_empty()));
    col().shrink(0.0).gap(8.0).pad_each(EDGE, 4.0, EDGE, 12.0).children([
        TextField::area(draft, 4).mono().label("Markdown checklist").hint("Paste Markdown or one step per line:\n## Build\n- [ ] Wire API\n- [ ] Add tests").autofocus().el(),
        row().gap(6.0).justify(Justify::End).children([
            Button::new("Cancel").size(Size::Sm).on_click(move || open.set(false)).el(),
            Button::new("Replace checklist").size(Size::Sm).variant(Variant::Primary).disabled(blank).on_click(move || own.import()).el(),
        ]),
    ])
}

fn glyph(status: &ChecklistStatus, running: bool, ink: Signal<Color>) -> El {
    let icon: Icon = match status {
        ChecklistStatus::Completed => icons::CHECK,
        ChecklistStatus::InProgress if running => return orb(OrbState::Working, || false),
        ChecklistStatus::InProgress => icons::CIRCLE_DOT,
        ChecklistStatus::Blocked => icons::ALERT_CIRCLE,
        ChecklistStatus::Skipped => icons::MINUS_CIRCLE,
        _ => icons::CIRCLE,
    };
    klein_look::icon(icon, 12.0).color(ink)
}

fn step_row(pane: &Pane, item: Signal<(usize, ChecklistStep)>) -> El {
    let (app, editing, running) = (pane.app, pane.editing, pane.running);
    let id = item.peek().1.id;
    let own = id.clone();
    let is_edited = memo(move || editing.with(|editing| editing.as_deref() == Some(own.as_str())));
    let status = memo(move || item.with(|(_, step)| step.status.clone()));
    let text = memo(move || item.with(|(_, step)| step.text.clone()));
    // The box reaches a pixel over the edge of its row, as its margins have it.
    let e = row().align(Align::Start).gap(9.0).radius(size::ITEM_RADIUS).pad_each(0.0, 6.0, 8.0, 6.0);
    let (over, key) = (e.hovered(), e.focused_by_key());
    let near = memo(move || over.get() || key.get());
    e.bg(eased(move || if near.get() || is_edited.get() { tokens().hover } else { Color::CLEAR }, FAST, EASE));
    e.role(Role::Group).label(move || item.with(|(at, step)| format!("Step {}, {}", at + 1, status_label(&step.status))));

    let (own, own_id) = (pane.clone(), id.clone());
    let (check, feel) = bare(12.0, 1.0, move || own.with_key(|key| app.toggle_step(key, &own_id, None)));
    let ink = eased(
        move || match status.get() {
            _ if feel.hover() => foreground(),
            ChecklistStatus::InProgress => foreground(),
            ChecklistStatus::Blocked => tokens().amber,
            _ => muted(),
        },
        FAST,
        EASE,
    );
    check
        .size(24.0, 20.0)
        .offset((-1.0, 0.0))
        .shrink(0.0)
        .center()
        .label(move || {
            let to = if status.get() == ChecklistStatus::Completed { "incomplete" } else { "complete" };
            format!("Mark \"{}\" {to}", text.get())
        })
        .child(row().center().each(
            move || vec![(status.get(), running.get())],
            |(status, running)| (status.as_str().to_owned(), *running),
            move |state| {
                let (status, running) = state.peek();
                glyph(&status, running, ink)
            },
        ));
    let own = pane.clone();
    e.child(check).child(row().grow().min_w(0.0).swap(is_edited, move |edited| {
        if edited { edit_box(&own, item) } else { step_body(&own, item) }
    }));
    let own = pane.clone();
    e.child_if(memo(move || !is_edited.get()), move || step_actions(&own, item, near))
}

fn step_body(pane: &Pane, item: Signal<(usize, ChecklistStep)>) -> El {
    let (app, editing) = (pane.app, pane.editing);
    let id = item.peek().1.id;
    let (one, two) = (id.clone(), id);
    let status = memo(move || item.with(|(_, step)| step.status.clone()));
    let text = memo(move || item.with(|(_, step)| step.text.clone()));
    let (edit, _) = bare(0.0, 1.0, move || editing.set(Some(one.clone())));
    let said = rich(move || {
        let strike = status.get() == ChecklistStatus::Skipped;
        text.with(|text| Rich::new().span(text, SpanStyle { strike, ..SpanStyle::default() }))
    });
    said.text_as(move || ROW.style(match status.get() {
        ChecklistStatus::Completed | ChecklistStatus::Skipped => muted(),
        ChecklistStatus::Pending => secondary(),
        _ => foreground(),
    }));
    edit.label(text).title("Click to edit step or status").child(said.shrink(1.0));
    let note = memo(move || item.with(|(_, step)| step.note.clone().unwrap_or_default()));
    let files = memo(move || item.with(|(_, step)| step.files.clone().unwrap_or_default()));
    let target = memo(move || app.active_target().is_some());
    col().grow().min_w(0.0).align(Align::Start).on_double_click(move |_| editing.set(Some(two.clone())))
        .child(edit.w(Len::Part(1.0)))
        .child_if(memo(move || !note.with(String::is_empty)), move || col().pad_each(0.0, 2.0, 0.0, 0.0).child(words(note, Type::META).color(muted)))
        .child_if(memo(move || !files.with(Vec::is_empty)), move || {
            row().wrap().gap_xy(12.0, 4.0).pad_each(0.0, 2.0, 0.0, 0.0).each(move || files.get(), Clone::clone, move |file| {
                let path = file.peek();
                let name = path.rsplit(['/', '\\']).next().filter(|name| !name.is_empty()).unwrap_or(&path).to_owned();
                let own = path.clone();
                let (e, feel) = bare(size::RADIUS_XS, 1.0, move || if target.peek() { app.open_active_file(Some(&own)) });
                let lit = move || feel.hover() && target.get();
                let ink = eased(move || if lit() { foreground() } else { muted() }, FAST, EASE);
                e.gap(4.0).align(Align::Center).max_w(180.0).label(name.clone()).title(path).disabled(move || !target.get()).children([
                    klein_look::icon(icons::FILE_CODE2, 12.0).color(ink).shrink(0.0),
                    underlined(name, Type::new(size::TEXT_META, 18.0), ink, 3.0, lit).shrink(1.0).min_w(0.0),
                ])
            })
        })
}

/// They lie over the end of the row, so that a long step has all of its width until then.
fn step_actions(pane: &Pane, item: Signal<(usize, ChecklistStep)>, near: Signal<bool>) -> El {
    let (app, can_send, list) = (pane.app, pane.can_send, pane.list);
    let id = item.peek().1.id;
    let small = |name: &'static str, tip: &'static str, icon| small_icon(name, icon, 12.0).tip(tip);
    let act = |f: fn(&Pane, &str)| {
        let (own, id) = (pane.clone(), id.clone());
        move || f(&own, &id)
    };
    let can_run = memo(move || can_send.get() && item.with(|(_, step)| !matches!(step.status, ChecklistStatus::Completed | ChecklistStatus::Skipped)));
    let first = memo(move || item.with(|(at, _)| *at == 0));
    let last = memo(move || item.with(|(at, _)| list.with(|list| list.as_ref().is_none_or(|list| at + 1 >= list.items.len()))));
    let run = move || {
        small("Work on this step", "Ask agent to work on this step", icons::PLAY).on_click(move || {
            if let Some(tab) = app.active_tab_id.peek() {
                app.run_step(&tab, &item.peek().1);
            }
        }).el()
    };
    let seen = eased(move || if near.get() { 1.0 } else { 0.0 }, FAST, EASE);
    let e = row().align(Align::Center).h(28.0).pad_each(24.0, 0.0, 0.0, 0.0).pin(None, Some(2.0), Some(4.0), None).opacity(seen);
    e.bg(move || {
        let t = tokens();
        let ground: Color = t.exact.foreground.mix(0.05, t.exact.shade).into();
        let wide = if can_run.get() { 120.0 } else { 96.0 };
        Fill::linear((0.0, 0.0), (1.0, 0.0), &[(0.0, klein_look::fade(ground, 0.0)), (20.0 / wide, ground), (1.0, ground)])
    });
    let small = |name: &'static str, tip: &'static str, icon| -> IconButton { small_icon(name, icon, 12.0).tip(tip) };
    e.child_if(can_run, run).children([
        small("Move up", "Move up", icons::ARROW_UP).disabled(first).on_click(act(|pane, id| pane.move_step(id, -1))).el(),
        small("Move down", "Move down", icons::ARROW_DOWN).disabled(last).on_click(act(|pane, id| pane.move_step(id, 1))).el(),
        small("Delete step", "Delete step", icons::TRASH2).danger().on_click(act(|pane, id| pane.with_key(|key| pane.app.remove_step(key, id)))).el(),
    ])
}

fn edit_box(pane: &Pane, item: Signal<(usize, ChecklistStep)>) -> El {
    let (app, editing) = (pane.app, pane.editing);
    let (_, step) = item.peek();
    let (text, note) = (signal(step.text), signal(step.note.unwrap_or_default()));
    let (own, id) = (pane.clone(), step.id);
    let save = {
        let id = id.clone();
        Rc::new(move || {
            let wanted = text.peek().trim().to_owned();
            if !wanted.is_empty() {
                let note = note.peek().trim().to_owned();
                let patch = ChecklistStepPatch { text: Some(wanted), note: Some(Some(note).filter(|note| !note.is_empty())), ..ChecklistStepPatch::default() };
                own.with_key(|key| app.update_step(key, &id, &patch));
            }
            editing.set(None);
        })
    };
    let (one, two, click) = (save.clone(), save.clone(), save);
    let escape = move |event: &KeyEvent| {
        let escape = event.down && event.key == Key::Escape;
        if escape {
            editing.set(None);
        }
        escape
    };
    let own = pane.clone();
    let status = Select::new(
        STATUSES.iter().map(|(status, label)| (status.clone(), (*label).to_owned())).collect::<Vec<_>>(),
        move || item.with(|(_, step)| step.status.clone()),
        move |to: ChecklistStatus| own.with_key(|key| app.toggle_step(key, &id, Some(&to))),
    );
    col().grow().min_w(0.0).gap(4.0).children([
        TextField::new(text).inline().label("Step text").autofocus().on_submit(move |_| one()).el().on_key(escape),
        plain_hint(TextField::new(note).inline().typed(Type::new(size::TEXT_META, 20.0)).label("Step note").hint("Optional note\u{2026}").on_submit(move |_| two()).el()).color(secondary).on_key(escape),
        row().wrap().gap(6.0).align(Align::Center).justify(Justify::Between).pad_each(0.0, 6.0, 0.0, 0.0).children([
            status.label("Step status").el().grow(),
            row().gap(6.0).children([
                Button::new("Cancel").size(Size::Sm).on_click(move || editing.set(None)).el(),
                Button::new("Save").size(Size::Sm).variant(Variant::Primary).on_click(move || click()).el(),
            ]),
        ]),
    ])
}

fn foot(pane: &Pane) -> El {
    let (app, list, progress, running, can_send) = (pane.app, pane.list, pane.progress, pane.running, pane.can_send);
    // The agent's list is the agent's; one adds to a list of one's own.
    let mine = memo(move || list.with(|list| list.as_ref().is_some_and(|list| list.source == ChecklistOrigin::User)));
    let own = pane.clone();
    let adder = move || {
        let adder = own.clone();
        add_line(&own, "Add step (or Section: Step)\u{2026}", move |blank| {
            row().shrink(0.0).child_if(memo(move || !blank.get()), move || {
                let adder = adder.clone();
                row().pad_each(6.0, 0.0, 0.0, 0.0).child(Button::new("Add").size(Size::Sm).variant(Variant::Primary).on_click(move || adder.add()).el())
            })
        })
    };
    let more = memo(move || can_send.get() && progress.with(|progress| progress.remaining > 0));
    let open = signal(None::<Overlay>);
    on_cleanup(move || {
        if let Some(shown) = open.peek() {
            shown.close();
        }
    });
    let button = Rc::new(Cell::new(None::<El>));
    let own = button.clone();
    let hand = move || {
        if let Some(shown) = open.peek() {
            return shown.close();
        }
        let Some(button) = own.get() else { return };
        let found: Vec<ProviderId> = app.active_tab.peek().and_then(|tab| app.providers.with_peek(|all| all.get(&tab.connection_id).cloned().flatten())).iter().flat_map(|all| all.iter()).filter(|entry| entry.installed).map(|entry| entry.provider.clone()).collect();
        let found = if found.is_empty() { PROVIDER_LABELS.iter().map(|(provider, _)| provider.clone()).collect() } else { found };
        let entries: Vec<Entry> = std::iter::once(Entry::Heading("Continue checklist in new chat with\u{2026}".to_owned()))
            .chain(found.iter().map(|provider| {
                let (own, shown) = (provider.clone(), provider.clone());
                MenuItem::new(provider_label(provider), move || app.hand_off_checklist(&own)).content(move || {
                    row().gap(10.0).align(Align::Center).children([
                        row().size(14.0, 14.0).shrink(0.0).children(provider_brand(shown.as_str()).and_then(|brand| brand_icon(brand, 14.0))),
                        words(provider_label(&shown).to_owned(), ROW).color(foreground).one_line(),
                    ])
                }).into()
            }))
            .collect();
        // It opens upwards, 6 over the button: the head of it is 32 high, as each row is.
        let (bounds, high) = (button.bounds(), 12.0 + 32.0 * entries.len() as f32);
        let closed = counted(app);
        let shown = Menu::new(At::Point(bounds.x, (bounds.y - 6.0 - high).max(8.0)), entries).keyboard(true).name("Hand off checklist").on_close(move || {
            closed();
            open.set(None);
        }).open();
        open.set(Some(shown));
    };
    let hand = box_button("Hand off\u{2026}", |ink| klein_look::icon(icons::ARROW_RIGHT_LEFT, 12.0).color(ink), signal(false), Some(memo(move || open.with(Option::is_some))), hand)
        .title("Hand off remaining checklist items to a new chat with another agent");
    button.set(Some(hand));
    // The words of "Hand off" are in line with the rest, and its ground reaches past them.
    col().shrink(0.0).gap(8.0).pad_each(EDGE - 10.0, 8.0, EDGE, 16.0).child_if(mine, move || col().pad_each(10.0, 0.0, 0.0, 0.0).child(adder())).child(
        row().wrap().gap(6.0).align(Align::Center)
            .child_if(more, move || {
                row().pad_each(10.0, 0.0, 0.0, 0.0).child(Button::new(move || format!("Continue ({})", progress.with(|progress| progress.remaining)))
                    .size(Size::Sm)
                    .variant(Variant::Primary)
                    .icon(icons::PLAY, 12.0)
                    .tip("Ask the current agent to work through the remaining unchecked items")
                    .disabled(running)
                    .on_click(move || app.continue_checklist())
                    .el())
            })
            .child(hand),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_section_can_be_typed_before_a_step() {
        let of = |raw: &str| step_of(raw, Some("Build".to_owned())).map(|step| (step.group.unwrap_or_default(), step.text));
        let is = |group: &str, text: &str| Some((group.to_owned(), text.to_owned()));
        assert_eq!(of("  Verify:  run it "), is("Verify", "run it"));
        assert_eq!(of("run it"), is("Build", "run it"));
        assert_eq!(of("http://x.y"), is("Build", "http://x.y"));
        assert_eq!(of("a: b"), is("Build", "a: b"));
        assert_eq!(of("   "), None);
    }
}
