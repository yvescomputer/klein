//! The launcher: one field that takes a tab, an address, a file of the folder or a command after ">", and under it what it
//! finds. It is the page of an empty panel, and what opens behind the "+".

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_app::App;
use klein_kit::{Act, Bar, TextField, Tip, beside_bars, scrollbar};
use klein_look::icons::{self, Icon};
use klein_look::{Type, Typed, size, tokens, words};
use klein_model::files_tree::{file_name, looks_like_address};
use klein_wire::DirTarget;

use crate::files::glyph;
use crate::parts::*;

/// A tab the launcher can open.
#[derive(Clone)]
pub struct Choice {
    pub key: &'static str,
    pub label: &'static str,
    pub what_for: &'static str,
    /// 16 wide, shown at 14.
    pub icon: Icon,
    /// Typed alone, it picks the tab.
    pub letter: &'static str,
    pub available: bool,
    /// Already there: picking it brings it to front.
    pub open: bool,
    pub act: Act,
}
impl PartialEq for Choice {
    fn eq(&self, other: &Self) -> bool {
        self.key == other.key && self.label == other.label && self.available == other.available && self.open == other.open
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Place {
    Page,
    Popover,
}

/// What the launcher works with.
#[derive(Clone)]
pub struct Launcher {
    pub choices: Rc<dyn Fn() -> Vec<Choice>>,
    /// The folder whose files it finds.
    pub target: Rc<dyn Fn() -> Option<DirTarget>>,
    pub browse: Rc<dyn Fn(&str)>,
    pub open_file: Rc<dyn Fn(&str)>,
    pub run: Rc<dyn Fn(&str)>,
}

/// A row of it.
#[derive(Clone)]
struct Found {
    id: String,
    icon: (Icon, f32),
    /// What is before the part that stands out, that part, and what is after it.
    label: (String, String, &'static str),
    code: bool,
    hint: Option<String>,
    choice: Option<Choice>,
    act: Act,
}
impl PartialEq for Found {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id && self.label == other.label && self.hint == other.hint && self.choice == other.choice
    }
}
impl Found {
    fn plain(id: String, icon: (Icon, f32), label: &str, act: Act) -> Found {
        Found { id, icon, label: (label.to_owned(), String::new(), ""), code: false, hint: None, choice: None, act }
    }
}

fn results(with: &Launcher, typed: &str, files: &[String]) -> Vec<Found> {
    let choices = (with.choices)().into_iter().filter(|choice| choice.available);
    let row = |choice: &Choice| Found::plain(format!("option:{}", choice.key), (choice.icon, 16.0), choice.label, choice.act.clone());
    if typed.is_empty() {
        return choices.map(|choice| Found { choice: Some(choice.clone()), ..row(&choice) }).collect();
    }
    if typed.starts_with('>') || typed.starts_with("$ ") {
        let command = typed[1..].trim_start().to_owned();
        if command.is_empty() || (with.target)().is_none() {
            return vec![];
        }
        let (run, line) = (with.run.clone(), command.clone());
        return vec![Found {
            label: ("Run ".to_owned(), command, ""),
            code: true,
            hint: Some("in this chat's folder".to_owned()),
            ..Found::plain("run".to_owned(), (icons::SQUARE_TERMINAL, 14.0), "", Rc::new(move || run(&line)))
        }];
    }
    let lower = typed.to_lowercase();
    let mut out: Vec<Found> = choices
        .filter(|choice| {
            let label = choice.label.to_lowercase();
            lower == choice.letter.to_lowercase()
                || choice.key == "run" && "run".starts_with(&lower)
                || label.starts_with(&lower)
                || lower.encode_utf16().count() > 2 && label.contains(&lower)
        })
        .map(|choice| Found { hint: choice.open.then(|| "open".to_owned()), ..row(&choice) })
        .collect();
    let browse = || -> Act {
        let (browse, typed) = (with.browse.clone(), typed.to_owned());
        Rc::new(move || browse(&typed))
    };
    let address = looks_like_address(typed);
    if address {
        out.push(Found {
            label: ("Open ".to_owned(), typed.to_owned(), ""),
            hint: Some("Browser".to_owned()),
            ..Found::plain("address".to_owned(), (icons::GLOBE2, 14.0), "", browse())
        });
    }
    out.extend(files.iter().map(|path| {
        let (open, own) = (with.open_file.clone(), path.clone());
        Found {
            hint: Some(path.clone()),
            ..Found::plain(format!("file:{path}"), (glyph(path), 14.0), file_name(path), Rc::new(move || open(&own)))
        }
    }));
    if !address {
        out.push(Found {
            label: ("Search the web for \u{201c}".to_owned(), typed.to_owned(), "\u{201d}"),
            hint: Some("Browser".to_owned()),
            ..Found::plain("search".to_owned(), (icons::SEARCH, 14.0), "", browse())
        });
    }
    out
}

/// `done` closes the popover, after a choice or for Escape.
pub fn launcher(app: App, with: &Launcher, place: Place, done: Option<Act>) -> El {
    let (query, cursor, files) = (signal(String::new()), signal(0usize), signal(Vec::<String>::new()));
    let typed = memo(move || query.with(|query| query.trim().to_owned()));

    // Files that match, a beat after typing stops.
    let (asked, wait) = (Rc::new(Cell::new(0u64)), Rc::new(RefCell::new(None::<Timer>)));
    let target = with.target.clone();
    let wanted = memo(move || target());
    let gone = (asked.clone(), wait.clone());
    effect(move || {
        let (typed, target) = (typed.get(), wanted.get());
        let turn = asked.get() + 1;
        asked.set(turn);
        if let Some(before) = wait.take() {
            before.stop();
        }
        let Some(target) = target.filter(|_| typed.encode_utf16().count() >= 2 && !typed.starts_with('>') && !looks_like_address(&typed)) else {
            return files.set(vec![]);
        };
        let asked = asked.clone();
        *wait.borrow_mut() = Some(after(Duration::from_millis(90), move || {
            app.list_files(&target, &typed).then(move |found| {
                if asked.get() == turn {
                    let found = found.unwrap_or_default().into_iter().filter(|entry| !entry.directory).take(6);
                    files.set(found.map(|entry| entry.path).collect());
                }
            });
        }));
    });
    on_cleanup(move || {
        gone.0.set(u64::MAX);
        if let Some(before) = gone.1.take() {
            before.stop();
        }
    });

    let own = with.clone();
    let found = memo(move || typed.with(|typed| files.with(|files| results(&own, typed, files))));
    let index = memo(move || cursor.get().min(found.with(Vec::len).saturating_sub(1)));
    let choose = {
        let done = done.clone();
        move |found: &Found| {
            (found.act)();
            if let Some(done) = &done {
                done();
            }
        }
    };

    let field = TextField::new(query)
        .inline()
        .label("Open a tab, a page, a file, or a command")
        .hint("Open\u{2026}")
        .on_change(move |_| cursor.set(0))
        .autofocus()
        .el();
    plain_hint(field);
    let pick = choose.clone();
    field.grow().role(Role::ComboBox).expanded(true).on_key(move |event| {
        if !event.down {
            return false;
        }
        match event.key {
            Key::Down | Key::Up => {
                let count = found.with_peek(Vec::len);
                if count > 0 {
                    let step = if event.key == Key::Down { 1 } else { count - 1 };
                    cursor.set((index.peek() + step) % count);
                }
                count > 0
            }
            Key::Enter => {
                let Some(result) = found.peek().get(index.peek()).cloned() else { return false };
                pick(&result);
                query.set(String::new());
                true
            }
            Key::Escape if !query.with_peek(String::is_empty) => {
                query.set(String::new());
                cursor.set(0);
                true
            }
            Key::Escape => done.as_ref().is_some_and(|done| {
                done();
                true
            }),
            _ => false,
        }
    });
    let page = place == Place::Page;
    let line = move || tokens().hairline;
    let head = row()
        .align(Align::Center)
        .gap(8.0)
        .h(40.0)
        .pad_each(8.0, 0.0, 8.0, 5.0)
        .shrink(0.0)
        .children([
            klein_look::icon(icons::SEARCH, 14.0).color(muted),
            field,
            col().click_through().pin(Some(0.0), None, Some(0.0), Some(0.0)).h(1.0).bg(line),
        ])
        .on_event(move |event| {
            if matches!(event, Event::Down(_)) {
                field.focus();
            }
            false
        });

    let last = Rc::new(Cell::new(None));
    let rows = col().each(
        move || found.get().into_iter().enumerate().collect::<Vec<_>>(),
        |(_, found)| found.id.clone(),
        move |item| {
            let lit = memo(move || item.with(|(at, _)| *at) == index.get());
            let choose = choose.clone();
            let row = result_row(item.map_found(), lit, page, move || choose(&item.peek().1));
            effect(move || {
                if lit.get() {
                    row.reveal();
                }
            });
            on_real_move(row, last.clone(), move || cursor.set(item.with_peek(|(at, _)| *at)))
        },
    );
    let none = memo(move || found.with(Vec::is_empty));
    let list = rows
        .role(Role::List)
        .label(move || if typed.with(String::is_empty) { "Tabs".to_owned() } else { "Matches".to_owned() })
        .child_if(none, || {
            row().pad(8.0, 12.0).role(Role::ListItem).child(words("Nothing matches.", Type::META).color(muted))
        });
    let tip = memo(move || page && typed.with(String::is_empty));
    let content = col().child(list).child_if(tip, || {
        col().pad(8.0, 12.0).child(words("Type a web address, a file name, or > and a command.", Type::META).color(muted))
    });
    if page {
        let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).fill().child(
            col().pad_each(12.0, 4.0, 12.0, 24.0).gap(8.0).children([head, content]),
        );
        return col().grow().min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)]);
    }
    // The list scrolls under the field.
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).shrink(1.0).min_h(0.0).child(content);
    col().role(Role::Dialog).label("Open in panel").gap(6.0).pad(size::MENU_PAD, size::MENU_PAD).children([
        head,
        col().shrink(1.0).min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)]),
    ])
}

trait Rows {
    fn map_found(self) -> Signal<Found>;
}
impl Rows for Signal<(usize, Found)> {
    fn map_found(self) -> Signal<Found> {
        memo(move || self.with(|(_, found)| found.clone()))
    }
}

fn result_row(found: Signal<Found>, lit: Signal<bool>, page: bool, act: impl Fn() + 'static) -> El {
    let first = found.peek();
    let (e, feel) = bare(if page { size::ITEM_RADIUS } else { size::MENU_ROW_RADIUS }, -2.0, act);
    let label = rich(move || {
        found.with(|found| {
            let (before, strong, after) = &found.label;
            let style = if found.code {
                Type::new(size::TEXT_META, 20.0).mono().span()
            } else {
                ROW.weight(500.0).span()
            };
            Rich::new().text(before).span(strong, style).text(after)
        })
    });
    label.typed(ROW).color(foreground).one_line();
    let small = |text: String| words(text, SMALL.tracking(0.0)).color(muted).one_line();
    e.align(Align::Center)
        .gap(10.0)
        .min_h(32.0)
        .pad(8.0, 6.0)
        .keep_focus()
        .skip_tab()
        .role(Role::ListItem)
        .selected(lit)
        .label(move || found.with(|found| {
            let (before, strong, after) = &found.label;
            // The letter of a tab is part of what is written in its row.
            let (open, letter) = found.choice.as_ref().map_or((None, None), |choice| (choice.open.then(|| "Open".to_owned()), Some(choice.letter.to_owned())));
            let hint = found.hint.clone().filter(|_| found.choice.is_none());
            [open, Some(format!("{before}{strong}{after}")), hint, letter].into_iter().flatten().collect::<Vec<_>>().join(" ")
        }))
        .bg(move || if lit.get() || feel.hover() { tokens().hover } else { Color::CLEAR });
    let (icon, wide) = first.icon;
    e.child(klein_look::icons::icon_shown(icon, wide, 14.0).color(muted).shrink(0.0));
    let Some(choice) = first.choice else {
        return e
            .child(label.grow().min_w(0.0))
            .children(first.hint.map(|hint| row().shrink(1.0).max_w(Len::Part(0.5)).min_w(0.0).child(small(hint))));
    };
    e.title(choice.what_for).describe(choice.what_for);
    if page {
        e.child(label.shrink(0.0).min_w(64.0)).child(row().grow().min_w(0.0).child(small(choice.what_for.to_owned())));
    } else {
        e.child(label.grow().min_w(0.0));
    }
    e.child_if(memo(move || found.with(|found| found.choice.as_ref().is_some_and(|choice| choice.open))), move || small("Open".to_owned()).shrink(0.0))
        .child(small(choice.letter.to_owned()).shrink(0.0))
}
