//! What a turn did: groups of tool calls, each call and what it gave, thoughts, plans.

use hayai::*;
use klein_kit::{Bar, scrollbar};
use klein_look::{Type, Typed, icons, marks, size, tokens, words};
use klein_model::{item_words::*, items::{Item, TimelineItem, ToolItem}, reveal, shared::{clip::split_middle, klein_tools::klein_tool, timeline_rows::whole as made_whole}, workgroups::*};
use klein_prose::{DiffLook, Look, diff_view};
use klein_wire::{ChecklistItemStatus, RunStatus, ToolKind};
use std::{cell::RefCell, rc::Rc, sync::Arc};

use crate::{bits::*, cx::{Cx, Group, It, Row, Untracked}, images::{self, Snapshot}, message::prose, workflow::kind_of};

pub(crate) fn mark_of(name: &str) -> El {
    if name == "KleinMark" {
        return marks::mono_klein_mark(14.0).color(muted).shrink(0.0);
    }
    glyph(icons::by_name(name).unwrap_or(icons::WRENCH))
}

/// An entry that draws something: any tool, and a thought that has words or is being had.
fn draws(entry: &Item) -> bool {
    entry.tool().is_some() || entry.reasoning().is_some_and(|thought| thought.streaming || !thought.text.is_empty())
}

fn tools(group: &WorkGroupRow) -> Vec<&ToolItem> {
    group.entries.iter().filter_map(|entry| entry.tool()).collect()
}

/// A run of tool calls behind one line that sums it up. A lone call is its own line. `listed`: it starts open.
pub(crate) fn work_group(cx: &Cx, row: Signal<Group>, listed: bool, sticky: impl Fn() -> bool + 'static) -> El {
    let id = row.peek().id.clone();
    let chosen = cx.chosen.get(&reveal::group(&id), listed.then_some(true));
    let lone = memo(move || row.with(|row| tools(row).len() == 1));
    let open = memo(move || lone.get() || chosen.get() == Some(true));
    let running = memo(move || {
        let busy = row.with(|row| row.entries.iter().any(|entry| match &**entry {
            TimelineItem::Tool(tool) => tool.status == RunStatus::Running,
            TimelineItem::Reasoning(thought) => thought.streaming,
            _ => false,
        }));
        sticky() || busy
    });
    let base = cx.base;
    let head = move || {
        let sum = memo(move || row.with(|row| {
            let s = base.with(|base| summarize_group(&row.entries, running.get(), base));
            (s.verb, s.rest, s.mono)
        }));
        let failed = memo(move || row.with(|row| tools(row).iter().any(|tool| tool.status == RunStatus::Error)));
        let icon = memo(move || row.with(|row| group_icon(&tools(row))));
        let button = line(true, || false, move || chosen.set(Some(!open.peek())), |feel, ink| {
            let rest = rich(move || sum.with(|(_, rest, mono)| {
                let style = if *mono { LINE_META.mono() } else { LINE };
                Rich::new().span(rest, style.span())
            })).typed(LINE).color(ink).one_line().min_w(0.0);
            vec![
                row_of_icon(icon),
                hayai::row().min_w(0.0).align(Align::Center).children([
                    alive(move || running.get(), move || sum.with(|(verb, ..)| verb.clone()), LINE, ink).shrink(0.0),
                    words("\u{a0}", LINE).visible(move || sum.with(|(_, rest, _)| !rest.is_empty())),
                    whole(rest, move || sum.with(|(_, rest, _)| rest.clone())),
                ]),
                hayai::row().shrink(0.0).visible(failed).child_if(failed, || hayai::row().pad_each(-2.0, 0.0, 0.0, 0.0).child(klein_look::icon(icons::X, 12.0).color(|| tokens().rose))),
                caret(feel, open, true, true),
            ]
        });
        button.expanded(open).describe(move || if failed.get() { "Includes failed tools" } else if running.get() { "Running" } else { "" }.to_owned());
        outset(button)
    };
    let me = cx.clone();
    let body = move || {
        let cx = me.clone();
        let entries = move || row.with(|row| row.entries.iter().filter(|entry| draws(entry)).cloned().map(It).collect::<Vec<_>>());
        let rows = clamped(running, entries, move |entry| {
            if entry.peek().tool().is_some() {
                // A lone row being read stays when a second step gives it a line above.
                work_entry(&cx, entry, move || lone.get() && running.get(), move || if lone.peek() { chosen.set(Some(true)) })
            } else {
                thought(&cx, entry, true)
            }
        });
        let room = col().child(rows);
        effect(move || {
            let pad = (2.0, 4.0);
            room.pad_each(0.0, pad.0, 0.0, pad.1);
        });
        room
    };
    cx.arrive(&id, col()).child_if(move || !lone.get(), head).child(fold(move || open.get(), || false, false, body))
}

fn row_of_icon(name: Signal<&'static str>) -> El {
    row().size(14.0, 14.0).shrink(0.0).swap(name, mark_of)
}

/// At most five rows, and past that they scroll in place, following the newest while there is work. How tall that is
/// comes from the tallest, so that what opens in a row is never cut off.
fn clamped(follow: Signal<bool>, entries: impl Fn() -> Vec<It> + 'static, build: impl Fn(Signal<It>) -> El + 'static) -> El {
    const MOST: usize = 5;
    let tall: Signal<Vec<(String, Signal<(f32, f32)>)>> = signal(vec![]);
    let all = col().shrink(0.0).each(entries, |entry| entry.id().to_owned(), move |entry| {
        let el = col().shrink(0.0).child(build(entry));
        let (id, size) = (entry.peek().id().to_owned(), el.measured());
        let mine = id.clone();
        tall.update(|tall| tall.push((id, size)));
        on_cleanup(move || tall.update(|tall| tall.retain(|row| row.0 != mine)));
        el
    });
    let most = memo(move || tall.with(|tall| {
        if tall.len() <= MOST {
            return None;
        }
        let mut high: Vec<f32> = tall.iter().map(|row| row.1.get().1).collect();
        high.sort_by(|a, b| b.total_cmp(a));
        Some((high[..MOST].iter().sum::<f32>() + 2.0 * (MOST - 1) as f32).ceil())
    }));
    let view = col().pad(8.0, 0.0).scroll().scrollbars(Bars::Never).focus_ring(false).child(all);
    let (at, size, content) = (view.scrolled(), view.measured(), view.content_size());
    let was = std::cell::Cell::new(0.0f32);
    effect(move || {
        view.max_h(most.get().map_or(Len::Auto, Len::Px));
    });
    effect(move || {
        let tall = content.get().1;
        let before = was.replace(tall);
        let seen = size.peek().1;
        if follow.peek() && tall > before && before - at.peek().1 - seen < 48.0 {
            view.scroll_to(None, Some(tall), false);
        }
    });
    effect(move || {
        view.fade_edges(if at.get().1 > 4.0 { 18.0 } else { 0.0 }, 0.0, 0.0, 0.0);
    });
    col().pad(-8.0, 0.0).child(col().children([view, scrollbar(view, Bar::PAGE)]))
}

/// What a call's row says and holds.
#[derive(Clone, PartialEq, Default)]
struct Said {
    action: String,
    detail: String,
    /// All of what the detail cuts short.
    full: String,
    plain: bool,
    command: String,
    plan: Option<String>,
    diffs: bool,
    icon: &'static str,
    status: Option<RunStatus>,
}

fn said(item: &ToolItem, base: &PathBase) -> Said {
    let klein = klein_tool(&item.name, item.title.as_deref());
    let files = change_paths(item);
    let detail = if files.len() > 1 { pluralize(files.len(), "file") } else { tool_detail(item, base) };
    let command = if item.tool_kind == ToolKind::Shell { tool_command(item) } else { String::new() };
    let full = if let Some(klein) = &klein {
        format!("{} · {}", klein.server, klein.tool)
    } else if files.len() > 1 {
        files.join("\n")
    } else if !command.is_empty() {
        command.clone()
    } else {
        tool_detail(item, &PathBase::default())
    };
    Said {
        action: entry_action(item),
        plain: files.len() > 1 || klein.is_some(),
        detail,
        full,
        command,
        plan: tool_plan(item).map(Into::into),
        diffs: item.tool_kind == ToolKind::FileEdit && has_edit_diffs(&item.input),
        icon: if klein.is_some() { "KleinMark" } else { tool_icon(&item.tool_kind) },
        status: Some(item.status.clone()),
    }
}

pub(crate) const HEAD: usize = 1_500;
pub(crate) const TAIL: usize = 2_500;

/// One tool call: what it did, and, opened, what it gave. A saved call comes without its long texts; pointing at the row
/// reads them.
fn work_entry(cx: &Cx, row: Signal<It>, live: impl Fn() -> bool + 'static, opened: impl Fn() + 'static) -> El {
    let first = row.peek();
    let id = first.id().to_owned();
    let open = cx.open.get(&reveal::tool(&id), false);
    let near = signal(false);
    let app = cx.app;
    // The row with its long texts once they are here, and whether it waits for them.
    let item = memo(move || {
        let item = row.get();
        let cut = item.tool().and_then(|tool| tool.cut.as_ref()).map(|cut| cut.id);
        match cut.filter(|_| open.get() || near.get()) {
            None => (item, cut.is_none()),
            Some(id) => match app.body(id) {
                Some(body) => (It(Arc::new(made_whole(&item, &body))), true),
                None => (item, false),
            },
        }
    });
    let tool = move |f: &mut dyn FnMut(&ToolItem)| item.with(|(item, _)| if let Some(tool) = item.tool() { f(tool) });
    let base = cx.base;
    let says = memo(move || {
        let mut all = Said::default();
        tool(&mut |tool| all = base.with(|base| said(tool, base)));
        all
    });
    let image = images::snapshot(cx, &id, item_path(row));
    let has_image = memo(move || matches!(image.get(), Snapshot::Here(_)));
    // The picture is the output: Claude's "[image]" says less.
    let output = memo(move || {
        let mut output = String::new();
        tool(&mut |tool| if !(has_image.get() && tool.output.trim() == "[image]") { output = tool.output.clone() });
        Rc::<str>::from(output)
    });
    let has_body = memo(move || {
        let mut extra = false;
        tool(&mut |tool| extra = has_extra_input(tool));
        says.with(|says| says.plan.is_some() || says.diffs || !says.command.is_empty()) || !output.with(|output| output.is_empty()) || extra
    });
    let opens = memo(move || has_body.get() || has_image.get());
    let moving = memo(move || says.with(|says| says.status == Some(RunStatus::Running)) || live());
    let status = memo(move || says.with(|says| says.status.clone()));
    let canceled = move || status.get() == Some(RunStatus::Canceled);
    let button = line(true, move || !opens.get(), move || {
        open.update(|open| *open = !*open);
        opened();
    }, |feel, ink| {
        let icon = memo(move || says.with(|says| says.icon));
        let plain = memo(move || says.with(|says| says.plain));
        let detail = move |plain: bool| sought(move || says.with(|says| says.detail.clone()), if plain { LINE } else { LINE_META.mono() }, true, move || ink.get()).shrink(1.0);
        vec![
            row_of_icon(icon),
            alive(move || moving.get(), move || says.with(|says| says.action.clone()), LINE, ink).shrink(0.0),
            whole(hayai::row().min_w(0.0).swap(plain, detail), move || says.with(|says| says.full.clone())).visible(move || says.with(|says| !says.detail.is_empty())),
            hayai::row().shrink(0.0).child_if(move || status.get() == Some(RunStatus::Error), || klein_look::icon(icons::X, 12.0).color(|| tokens().rose)),
            hayai::row().shrink(0.0).child_if(opens, move || caret(feel, open, false, false)),
        ]
    });
    button.opacity(move || if canceled() { 0.55 } else { 1.0 }).on_hover(move |on| if on { near.set(true) });
    button.on_focus(move |on| if on { near.set(true) });
    button.describe(move || match status.get() {
        Some(RunStatus::Error) => "Failed",
        Some(RunStatus::Running) => "Running",
        Some(RunStatus::Canceled) => "Stopped",
        _ => "",
    }.to_owned());
    unfolds(button, opens, open);
    let button = cx.mark(&format!("{id}:detail"), button);
    let flash = cx.flash;
    let (lit, mine) = (button, id.clone());
    effect(move || if flash.with(|flash| flash.as_ref() == Some(&mine)) {
        lit.child(col().click_through().fill().radius(size::RADIUS_SM).bg(|| tokens().selected).play(Keys::from(Motion::NONE).to(1.2, Motion::NONE.opacity(0.0))));
    });
    let (me, mine) = (cx.clone(), id.clone());
    let body = move || {
        let parts = col();
        let (cx, name) = (me.clone(), mine.clone());
        parts.child_if(has_image, move || {
            images::tool_picture(&cx, image, move || says.with(|says| says.detail.clone()))
        });
        let (cx, name) = (me.clone(), name);
        parts.child_if(has_body, move || entry_body(&cx, &name, item, says, output))
    };
    let shown = fold(move || open.get() && opens.get() && item.with(|item| item.1), || false, false, body);
    cx.mark(&id, col().child(outset(button)).child(shown))
}

/// `aria-expanded`, where there is something to open at all.
pub(crate) fn unfolds(button: El, opens: Signal<bool>, open: Signal<bool>) {
    effect(move || {
        let now = opens.get().then(|| open.get());
        button.semantics(|s| s.expanded = now);
    });
}

fn item_path(row: Signal<It>) -> Signal<Option<String>> {
    memo(move || row.with(|item| item.tool().and_then(klein_model::agents::image_read_path).map(str::to_owned)))
}

/// A surface for what a step gave, as tall as it gets before it scrolls.
fn printed(content: El, most: f32, end: bool) -> El {
    let view = col().max_h(most).scroll().scrollbars(Bars::Never).focus_ring(false).child(content);
    if end {
        // What matters in long or failed output is at its end.
        let (tall, done) = (view.content_size(), std::cell::Cell::new(false));
        effect(move || if tall.get().1 > 0.0 && !done.replace(true) {
            view.scroll_to(None, Some(tall.get().1), false);
        });
    }
    col().pad_each(0.0, 4.0, 0.0, 8.0).child(col().radius(size::RADIUS_MD).bg(|| tokens().card).clip().children([view, scrollbar(view, Bar::PAGE)]))
}

fn entry_body(cx: &Cx, id: &str, item: Signal<(It, bool)>, says: Signal<Said>, output: Signal<Rc<str>>) -> El {
    let full = cx.open.get(&format!("full:{id}"), false);
    let base = cx.base;
    if let Some(plan) = says.with_untracked(|says| says.plan.clone()) {
        let text: Rc<str> = plan.into();
        let content = col().pad(12.0, 10.0).child(prose(cx, move || text.clone(), || false, Look::NARRATION));
        return cx.mark(&format!("{id}:plan"), printed(content, 320.0, false));
    }
    let diffs = memo(move || item.with(|(item, _)| item.tool().filter(|tool| tool.tool_kind == ToolKind::FileEdit).and_then(|tool| edit_diffs(&tool.input)).map(|diffs| {
        diffs.into_iter().map(|diff| (diff.path, Rc::<str>::from(diff.patch), diff.numbered)).collect::<Vec<_>>()
    })));
    let failed = memo(move || says.with(|says| says.status == Some(RunStatus::Error)));
    let text = memo(move || {
        let bare = says.with(|says| says.command.is_empty()) && diffs.with(Option::is_none);
        output.with(|output| if !output.is_empty() || !bare {
            output.clone()
        } else {
            item.with(|(item, _)| item.tool().map(extra_input).unwrap_or_default().into())
        })
    });
    // The start and the end of a long one.
    let split = memo(move || text.with(|text| if full.get() { None } else {
        split_middle(text, HEAD, TAIL).map(|split| (split.head.to_owned(), split.tail.to_owned(), split.hidden_lines))
    }));
    // An applied edit's diff says it all; a failed one's error says why it isn't.
    let prints = memo(move || diffs.with(Option::is_none) || failed.get() && text.with(|text| !text.is_empty()));
    let ink = move || if failed.get() { tokens().rose } else { muted() };
    let (me, name) = (cx.clone(), id.to_owned());
    let print = move || {
        let (asked, gave, of, from) = (me.clone(), me.clone(), name.clone(), name.clone());
        let content = col().pad(12.0, 10.0)
            .child_if(move || says.with(|says| !says.command.is_empty()), move || {
                let line = rich(move || Rich::new().colored("$ ", muted()).text(&says.with(|says| says.command.clone()))).typed(Type::CODE).color(foreground);
                let set = move || klein_prose::found::Set { text: format!("$ {}", says.with(|says| says.command.clone())), base: Type::CODE.style(Color::CLEAR), spans: vec![] };
                asked.mark(&format!("{of}:command"), klein_prose::found::findable(line, set))
            })
            .child_if(move || text.with(|text| !text.is_empty()), move || {
                let all = gave.mark(&format!("{from}:output"), col()).child_if(move || split.with(Option::is_none), move || sought(move || text.get().to_string(), Type::CODE, false, ink));
                all.child_if(move || split.with(Option::is_some), move || {
                    let part = move |tail: bool| sought(move || split.with(|split| split.as_ref().map(|split| if tail { split.1.clone() } else { split.0.clone() }).unwrap_or_default()), Type::CODE, false, ink);
                    let more = klein_kit::Button::new(move || {
                        let lines = split.with(|split| split.as_ref().map_or(0, |split| split.2));
                        format!("{} hidden · Show all", if lines == 1 { "1 line".to_owned() } else { format!("{lines} lines") })
                    }).variant(klein_kit::Variant::Link).size(klein_kit::Size::Sm).on_click(move || full.set(true)).el();
                    col().children([part(false), hayai::row().pad(0.0, 4.0).unselectable().child(more), part(true)])
                });
                let room = col().child(all);
                effect(move || {
                    room.pad_each(0.0, if says.with(|says| says.command.is_empty()) { 0.0 } else { 4.0 }, 0.0, 0.0);
                });
                room
            });
        printed(content, 220.0, split.with_untracked(Option::is_some) || failed.peek())
    };
    let (me, name) = (cx.clone(), id.to_owned());
    let changes = move || {
        let (cx, name) = (me.clone(), name.clone());
        let parts = col().dynamic(move || {
            let all = diffs.get().unwrap_or_default();
            let several = all.len() > 1;
            all.into_iter().enumerate().flat_map(|(at, (path, patch, numbered))| {
                let mut parts = vec![];
                if at > 0 {
                    parts.push(hayai::row().h(1.0).bg(|| tokens().hairline));
                }
                if let Some(path) = path.filter(|_| several) {
                    let short = base.with(|base| short_path(&path, base));
                    parts.push(hayai::row().pad(12.0, 6.0).child(whole(cx.mark(&format!("{name}:diff:{at}:path"), sought(move || short.clone(), Type::META.mono(), true, muted)), move || path.clone())));
                    parts.push(hayai::row().h(1.0).bg(|| tokens().hairline));
                }
                parts.push(cx.mark(&format!("{name}:diff:{at}"), diff_view(move || patch.clone(), DiffLook { numbered, pad: 0.0, surface: |tokens| tokens.card })));
                parts
            }).collect()
        });
        printed(parts, 320.0, false).opacity(move || if failed.get() { 0.55 } else { 1.0 })
    };
    col().child_if(prints, print).child_if(move || diffs.with(Option::is_some), changes)
}

/// What the agent thinks. In a turn's work it then stays as a quiet line that opens onto the words; elsewhere it goes
/// once it is over, unless somebody has it open.
pub(crate) fn thought(cx: &Cx, row: Signal<It>, kept: bool) -> El {
    let id = row.peek().id().to_owned();
    let open = cx.open.get(&reveal::thought(&id), false);
    let streaming = memo(move || row.with(|item| item.reasoning().is_some_and(|thought| thought.streaming)));
    let text = memo(move || row.with(|item| Rc::<str>::from(item.reasoning().map(|thought| thought.text.as_str()).unwrap_or_default())));
    let has = memo(move || text.with(|text| !text.is_empty()));
    let stays = memo(move || kept && has.get());
    let settled = memo(move || !streaming.get() && (stays.get() || open.get()));
    let (me, mine) = (cx.clone(), id.clone());
    let drawn = move || {
        let head = memo(move || if settled.get() && !open.get() { text.with(|text| thought_headline(text).to_owned()) } else { String::new() });
        let button = line(true, || false, move || open.update(|open| *open = !*open), |feel, ink| vec![
            glyph(icons::BRAIN),
            alive(move || !settled.get(), move || if settled.get() { "Thought" } else { "Thinking…" }.to_owned(), LINE, ink).shrink(0.0),
            whole(cut(move || head.get(), LINE, move || ink.get()), move || head.get()).visible(move || head.with(|head| !head.is_empty())),
            hayai::row().shrink(0.0).child_if(settled, move || caret(feel, open, false, false)),
        ]);
        button.expanded(open);
        let cx = me.clone();
        let body = move || {
            let words = col().pad_each(24.0, 0.0, 0.0, 4.0).child(prose(&cx, move || text.get(), || false, Look::THINKING));
            let view = col().max_h(200.0).scroll().scrollbars(Bars::Never).focus_ring(false).child(words);
            let (at, size, tall, was) = (view.scrolled(), view.measured(), view.content_size(), std::cell::Cell::new(0.0f32));
            // Along with the newest thought, unless the reader went up.
            effect(move || {
                let now = tall.get().1;
                let before = was.replace(now);
                if streaming.peek() && now > before && before - at.peek().1 - size.peek().1 < 24.0 {
                    view.scroll_to(None, Some(now), false);
                }
            });
            col().pad_each(0.0, 4.0, 0.0, 0.0).child(col().children([view, scrollbar(view, Bar::PAGE)]))
        };
        col().child(outset(button)).child(fold(move || open.get() && has.get(), || false, false, body))
    };
    let shown = fold(move || streaming.get() || stays.get() || open.get(), || false, false, drawn);
    let _ = mine;
    cx.mark(&id, cx.arrive(&id, shown))
}

/// What a subagent did, in rows like those around it. Its approvals are answered where it runs. Where the steps are what was
/// asked to see, groups of them are `listed`.
pub(crate) fn steps(cx: &Cx, items: impl Fn() -> Vec<Item> + 'static, running: impl Fn() -> bool + 'static, listed: bool) -> El {
    let before: RefCell<Vec<TimelineRow>> = RefCell::default();
    let rows = memo(move || {
        let next = keep_groups(&before.borrow(), group_timeline(&items()));
        *before.borrow_mut() = next.clone();
        next.into_iter().filter(|row| !matches!(row.kind(), "permission" | "user" | "steer" | "changes" | "tool" | "other")).map(Row).collect::<Vec<_>>()
    });
    let running = memo(running);
    let last = memo(move || rows.with(|rows| rows.last().filter(|_| running.get()).map(|row| row.0.id().to_owned())));
    let me = cx.clone();
    col().gap(6.0).each(rows, |row| (kind_of(&row.0), row.0.id().to_owned()), move |row| {
        let first = row.peek();
        let id = first.0.id().to_owned();
        match kind_of(&first.0) {
            "group" => work_group(&me, group_of(row), listed, move || last.with(|last| last.as_ref() == Some(&id))),
            "assistant" => narration(&me, item_of(row)),
            "reasoning" => thought(&me, item_of(row), true),
            "subagent" => crate::subagent::subagent(&me, item_of(row)),
            "workflow" => crate::workflow::run(&me, item_of(row)),
            "plan" => plan(&me, item_of(row)),
            _ => crate::notice::notice(&me, row, |_| Default::default()),
        }
    })
}

/// The group or the item of a row, whose kind never changes.
pub(crate) fn group_of(row: Signal<Row>) -> Signal<Group> {
    memo(move || row.with(|row| Group(row.0.group().expect("a group stays one").clone())))
}
pub(crate) fn item_of(row: Signal<Row>) -> Signal<It> {
    memo(move || row.with(|row| It(row.0.item().expect("an item stays one").clone())))
}

fn narration(cx: &Cx, row: Signal<It>) -> El {
    let text = move || row.with(|item| Rc::<str>::from(item.assistant().map(|reply| reply.text.as_str()).unwrap_or_default()));
    let streaming = move || row.with(|item| item.assistant().is_some_and(|reply| reply.streaming));
    let id = row.peek().id().to_owned();
    cx.mark(&id, col().child(prose(cx, text, streaming, Look::THINKING)))
}

/// The agent's plan, step by step.
pub(crate) fn plan(cx: &Cx, row: Signal<It>) -> El {
    let steps = move || row.with(|item| item.plan().map(|plan| plan.steps.iter().enumerate().map(|(at, step)| (at, step.text.clone(), step.status.clone())).collect::<Vec<_>>()).unwrap_or_default());
    let id = row.peek().id().to_owned();
    let (me, of) = (cx.clone(), id.clone());
    let all = col().gap(8.0).pad(0.0, 2.0).each(steps, |step| step.0, move |step| {
        let icon = memo(move || step.with(|step| match step.2 {
            ChecklistItemStatus::Completed => 0,
            ChecklistItemStatus::InProgress => 1,
            _ => 2,
        }));
        let ink = move || if icon.get() == 1 { foreground() } else { muted() };
        let glyph = move |kind: i32| klein_look::icon([icons::CHECK, icons::CIRCLE_DOT, icons::CIRCLE][kind as usize], 12.0).color(ink);
        hayai::row().gap(10.0).align(Align::Start).children([
            hayai::row().size(14.0, 17.0).pad_each(0.0, 3.0, 0.0, 0.0).center().shrink(0.0).swap(icon, glyph),
            me.mark(&format!("{of}:{}", step.peek().0), sought(move || step.with(|step| step.1.clone()), Type::UI, false, ink)).grow(),
        ])
    });
    cx.mark(&id, cx.arrive(&id, all))
}
