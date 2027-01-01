//! The list of chats, gone through like an inbox. From the top: a new chat, search, what needs you, what came back, your
//! own chats, and folded away what still runs. Snoozed and projects wait at the foot as two rows of text that open
//! upward, one at a time, under the list.

use std::collections::{HashMap, HashSet};
use std::time::Duration;

use hayai::*;
use klein_app::App;
use klein_kit::{At, Button, IconButton, Menu, Size, Tip, Variant};
use klein_look::motion::{Appear, BASE, EASE, Moves, spring};
use klein_look::{icon, icons, mix, size, tokens, words};
use klein_model::chat_sort::filtering;
use klein_model::inbox::Section;
use klein_model::shared::ipc::default_chat_filter;
use klein_model::shelves::{Destination, SLIDE_MS};
use klein_model::sidebar_navigation::row_digit;
use klein_model::sidebar_shelves::Shelf;
use klein_model::state::replaceable_draft;
use klein_wire::MenuCommand;

mod base;
mod data;
mod drawer;
mod menus;
mod pet;
mod project;
mod row;
mod strips;

pub use base::{Shutting, web_key};

use base::*;
use data::{GroupData, Place, RowData, World};
use drawer::drawer_body;
use project::{Extra, more_button, project_group};
use row::{chat_row, snooze_label};
use strips::{at_foot, under_name};

const EARLIER_PAGE: usize = 20;
const EARLIER_KEY: &str = "klein.sidebar.earlier";
const WORKING_KEY: &str = "klein.sidebar.working";
/// Rows this close to the edge count as in sight, so a badge is there before its row is.
const NEAR: f32 = 120.0;

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
enum Drawer {
    Snoozed,
    Projects,
}

/// A little loop in the line of light from New chat.
fn night_sky() -> El {
    let ink = || mix(tokens().accent, 0.60, tokens().foreground);
    let sky = canvas(move |p| {
        let (ink, accent) = (ink(), tokens().accent);
        let trail = Path::svg("M6 27C40 36 93 25 87 13C81 2 53 43 127 18").unwrap_or_default();
        p.stroke(&trail, 1.25, Fill::linear((0.0, 0.0), (1.0, 0.0), &[(0.0, accent.a(0.0)), (0.55, accent.a(0.55)), (1.0, ink)]));
        for (star, part) in [("M128 9Q129 16 136 17Q129 18 128 26Q127 18 120 17Q127 16 128 9Z", 1.0), ("M51 12Q51.5 16 55 16.5Q51.5 17 51 21Q50.5 17 47 16.5Q50.5 16 51 12Z", 0.75)] {
            p.fill(&Path::svg(star).unwrap_or_default(), ink.a(part));
        }
        for (across, part, all) in [(2.0, 0.85, [(31.0, 22.0), (68.0, 34.0), (103.0, 15.0), (140.0, 29.0)].as_slice()), (1.5, 0.55, &[(14.0, 17.0), (42.0, 35.0), (61.0, 10.0), (94.0, 33.0), (113.0, 28.0), (143.0, 12.0)])] {
            for (x, y) in all {
                p.circle(*x, *y, across / 2.0, ink.a(part));
            }
        }
    });
    let glow = |at: (f32, f32), far: (f32, f32), c: fn() -> Color| {
        col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).bg(move || Fill::radial(at, far, &[(0.0, c()), (1.0, c().a(0.0))]))
    };
    col().size(164.0, 48.0).clip().click_through().role(Role::Image).label("Klein Nightly").children([
        glow((0.54, 0.46), (0.45, 0.45), || klein_look::fade(tokens().accent, 0.10)),
        glow((0.78, 0.36), (0.25, 0.55), || klein_look::fade(tokens().violet, 0.17)),
        sky.size(164.0, 48.0),
    ])
}

/// The name over a group of chats that stays in view.
fn head(name: &'static str) -> El {
    row().h(28.0).pad(PAD, 4.0).child(words(name, SMALL.body()).color(muted).role(Role::Heading))
}

/// The list. As wide as it is told; it fills the height. It counts as hidden while `App::chats_shown` says so.
pub fn sidebar(app: App) -> El {
    watch_wall(app);
    let ui = Ui::new(app);
    let drawer = signal(None::<Drawer>);
    let extra: Extra = signal(HashMap::new());
    let was_open = |key: &str| app.keep.get(key).as_deref() == Some("1");
    let keep_open = move |key: &str, open: bool| app.keep.set(key, if open { "1" } else { "0" });
    let working_open = signal(was_open(WORKING_KEY));
    let earlier_shown = signal(if was_open(EARLIER_KEY) { EARLIER_PAGE } else { 0 });
    let shown = memo(move || app.chats_shown());

    // ---- what there is ----

    let section = move |section: Section| {
        memo(move || {
            let tabs = app.list.with(|list| list.sections.of(section).clone());
            let tabs = match section {
                Section::Earlier => tabs[..tabs.len().min(earlier_shown.get())].to_vec(),
                Section::Working if !working_open.get() => return vec![],
                _ => tabs,
            };
            World::read(app).rows(&tabs, Place::Open, section == Section::Needs)
        })
    };
    let count = move |section: Section| memo(move || app.list.with(|list| list.sections.of(section).len()));
    let [needs, done, chats, earlier, working] = [Section::Needs, Section::Done, Section::Chats, Section::Earlier, Section::Working].map(section);
    let (earlier_count, working_count) = (count(Section::Earlier), count(Section::Working));
    let snoozed = memo(move || if drawer.get() == Some(Drawer::Snoozed) {
        World::read(app).rows(app.list.get().shelves.on(Shelf::Snoozed), Place::Away, false)
    } else {
        vec![]
    });
    let groups = memo(move || if drawer.get() == Some(Drawer::Projects) {
        let (world, all, collapsed) = (World::read(app), app.project_groups(), app.collapsed.get());
        let more = extra.get();
        all.iter().enumerate()
            .filter_map(|(at, group)| world.group(group, at.checked_sub(1).map(|at| &all[at]), more.get(&group.key).copied().unwrap_or(0), &collapsed))
            .collect::<Vec<GroupData>>()
    } else {
        vec![]
    });
    let projects = memo(move || menus::heads(app).len());
    let nothing = memo(move || app.list.with(|list| klein_model::inbox::SECTIONS.iter().all(|section| list.sections.of(*section).is_empty())));
    let scoped = memo(move || app.list_scope.get().and_then(|id| app.scoped_projects().iter().find(|project| project.id == id).map(|project| project.name.clone())));
    let narrowed = memo(move || scoped.with(Option::is_some) || app.chat_filter.with(|filter| filter.provider.is_some()));

    // ---- what the keys go by ----

    let order = memo(move || {
        let stops = |rows: &[RowData]| rows.iter().map(|row| Stop { id: row.id.clone(), nested: row.said.nested, saved: row.said.saved }).collect::<Vec<_>>();
        let list: Vec<Stop> = [needs, done, chats, earlier, working].iter().flat_map(|rows| rows.with(|rows| stops(rows))).collect();
        let mut foot = snoozed.with(|rows| stops(rows));
        groups.with(|groups| foot.extend(groups.iter().flat_map(|group| stops(&group.rows))));
        HashMap::from([(Part::List, list), (Part::Drawer, foot)])
    });
    effect(move || {
        let order = order.get();
        let mut seen = HashSet::new();
        // With the projects open, a chat can be listed twice; where it comes first counts.
        let all: Vec<(Part, &Stop)> = [Part::List, Part::Drawer]
            .iter()
            .flat_map(|zone| order[zone].iter().map(|stop| (*zone, stop)))
            .filter(|(_, stop)| seen.insert(stop.id.clone()))
            .collect();
        app.set_rows(all.iter().map(|(_, stop)| stop.id.clone()).collect());
        let open: Vec<&(Part, &Stop)> = all.iter().filter(|(_, stop)| !stop.saved).collect();
        let digits = if app.list_numbered.get() && shown.get() {
            open.iter().enumerate().filter_map(|(at, (zone, stop))| Some(((*zone, stop.id.clone()), row_digit(at, open.len())?))).collect()
        } else {
            HashMap::new()
        };
        if ui.digits.peek() != digits {
            ui.digits.set(digits);
        }
        ui.order.set(order);
    });
    effect(move || app.list_dragging.set(ui.carried.with(Option::is_some)));

    // ---- the list ----

    let view = col().grow().h(0.0).scroll().pad_each(INSET, 0.0, INSET, 16.0).gap(14.0);
    ui.views.update(|views| _ = views.insert(Part::List, view));
    // Asked for here first: these signals live as long as the scope that made them, and groups come and go.
    (view.placed(), view.scrolled(), view.measured(), view.content_size());
    let list_of = move |name: &'static str, rows: Signal<Vec<RowData>>| {
        col().role(Role::TabList).arrow_keys(Arrows::Column).label(name).each(rows, |row| row.id.clone(), move |row| gliding(chat_row(ui, Part::List, 0.0, row)))
    };
    let group = move |head: El| {
        let group = col().radius(size::RADIUS_MD).shrink(0.0);
        group.child(head.sticky(0.0).z(3)).child(under_name(view, group))
    };
    for (name, rows) in [("Needs you", needs), ("Done", done)] {
        view.child_if(memo(move || rows.with(|rows| !rows.is_empty())), move || gliding(group(head(name)).child(list_of(name, rows))));
    }
    view.child_if(memo(move || chats.with(|rows| !rows.is_empty()) || earlier_count.get() > 0), move || {
        gliding(group(head("Chats")).child(list_of("Chats", chats))
            // The read chats, behind one word that stays open or shut as it was left.
            .child_if(memo(move || earlier_count.get() > 0), move || {
                let open = memo(move || earlier_shown.get() > 0);
                wide(false, 30.0, PAD, 8.0, move || {
                    keep_open(EARLIER_KEY, !open.peek());
                    earlier_shown.set(if open.peek() { 0 } else { EARLIER_PAGE });
                }, move |feel| {
                    let ink = move || if feel.hover() { tokens().foreground } else { muted() };
                    vec![words("Earlier", SMALL).color(ink), row().w(8.0).child(caret(move || open.get(), move || open.get() || feel.hover() || feel.key(), ink).offset((-4.0, 0.0)))]
                }).expanded(open)
            })
            .child_if(memo(move || earlier.with(|rows| !rows.is_empty())), move || list_of("Earlier", earlier))
            .child_if(memo(move || (1..earlier_count.get()).contains(&earlier_shown.get())), move || {
                more_button(0.0, || "More".into(), move || earlier_shown.update(|shown| *shown += EARLIER_PAGE))
            }))
    });
    view.child_if(memo(move || working_count.get() > 0), move || {
        // The chat in front is one of them.
        let here = memo(move || {
            let world = World::read(app);
            app.list.with(|list| list.sections.working.iter().any(|tab| world.has_active(tab)))
        });
        let button = wide(true, 28.0, PAD, 8.0, move || {
            keep_open(WORKING_KEY, !working_open.peek());
            working_open.update(|open| *open = !*open);
        }, move |feel| {
            let ink = move || if here.get() || feel.hover() { tokens().foreground } else { muted() };
            vec![
                words("Working", SMALL).color(ink),
                row().w(8.0).child(caret(move || working_open.get(), || true, ink).offset((-4.0, 0.0))),
                col().grow(),
                words(move || if working_open.get() { String::new() } else { working_count.get().to_string() }, SMALL.tabular()).color(muted),
            ]
        });
        button.expanded(working_open).title(move || if working_open.get() {
            String::new()
        } else {
            app.list.with(|list| list.sections.working.iter().map(|tab| tab.title.clone()).collect::<Vec<_>>().join("\n"))
        });
        gliding(group(row().child(button.grow())).child_if(memo(move || working.with(|rows| !rows.is_empty())), move || list_of("Working", working)))
    });
    view.child_if(nothing, move || {
        col().swap(narrowed, move |narrowed| {
            if narrowed {
                note("No chats match this filter.", Some(("Show all chats", std::rc::Rc::new(move || {
                    app.scope_list(None);
                    app.filter_list(default_chat_filter());
                }))))
            } else {
                col().dynamic(move || {
                    let bare = app.scoped_projects().is_empty();
                    vec![note("Chats you start stay here until you archive them.", bare.then(|| -> (&'static str, klein_kit::Act) { ("Open a folder…", std::rc::Rc::new(move || app.scoped_add_project())) }))]
                })
            }
        })
    });
    keep_in_view(ui, view, shown, order);

    // ---- the foot ----

    let foot = col().shrink(0.0).pad_each(0.0, 6.0, 0.0, 10.0);
    let carries_chat = memo(move || match ui.carried.get() {
        Some(Carried::Chat(id)) => Some(id),
        _ => None,
    });
    // What a drag can reach shows up at the foot, where it moves no row from under the pointer.
    for (to, label) in [(Destination::Pinned, "Pinned"), (Destination::Archived, "Archive")] {
        foot.child_if(memo(move || carries_chat.with(|id| id.as_ref().is_some_and(|id| app.can_move_row(id, to)))), move || {
            let e = drawer_row(None, |_| vec![words(label, NAME).color(muted)], || ());
            let over = e.drop_target(move |cargo: &ChatCargo, _| app.move_row(&cargo.0, to));
            inset(e.bg(move || if over.get() { tokens().selected } else { Color::CLEAR }))
        });
    }
    let snoozed_count = memo(move || app.list.with(|list| list.shelves.on(Shelf::Snoozed).len()));
    let drawer_button = move |which: Drawer, name: &'static str, count: Signal<usize>, over: Signal<bool>| {
        let open = memo(move || drawer.get() == Some(which));
        drawer_row(Some(open), move |feel| {
            let ink = move || if open.get() || feel.hover() { tokens().foreground } else { muted() };
            vec![
                words(move || if which == Drawer::Snoozed && over.get() { snooze_label(ui) } else { name.to_owned() }, NAME).color(ink),
                row().w(8.0).child(caret(move || open.get(), move || open.get() || feel.hover() || feel.key(), ink).offset((-4.0, 0.0))),
                col().grow(),
                words(move || if count.get() > 0 { count.get().to_string() } else { String::new() }, SMALL.tabular()).color(muted),
            ]
        }, move || drawer.set(if open.peek() { None } else { Some(which) }))
    };
    foot.child_if(memo(move || snoozed_count.get() > 0 || drawer.get() == Some(Drawer::Snoozed) || carries_chat.with(Option::is_some) && drawer.get() != Some(Drawer::Projects)), move || {
        let lit = signal(false);
        let e = drawer_button(Drawer::Snoozed, "Snoozed", snoozed_count, lit);
        let can = memo(move || carries_chat.with(|id| id.as_ref().is_some_and(|id| app.can_move_row(id, Destination::Snoozed))));
        let over = e.drop_target(move |cargo: &ChatCargo, _| if app.can_move_row(&cargo.0, Destination::Snoozed) { app.move_row(&cargo.0, Destination::Snoozed) });
        effect(move || lit.set(over.get() && can.get()));
        inset(e.bg(move || if lit.get() { tokens().selected } else { Color::CLEAR }))
    });
    foot.child(drawer_body(ui, move || drawer.get() == Some(Drawer::Snoozed), view, move |_| {
        col().child_if(memo(move || snoozed.with(|rows| !rows.is_empty())), move || {
            col().role(Role::TabList).arrow_keys(Arrows::Column).label("Snoozed").each(snoozed, |row| row.id.clone(), move |row| chat_row(ui, Part::Drawer, 0.0, row))
        }).child_if(memo(move || snoozed.with(Vec::is_empty) && snoozed_count.get() == 0), || note("Nothing is snoozed.", None))
    }));
    let projects_row = drawer_button(Drawer::Projects, "Projects", projects, signal(false));
    let over = projects_row.drop_target(|_: &ChatCargo, _| ());
    effect(move || if over.get() { drawer.set(Some(Drawer::Projects)) });
    projects_row.child_if(memo(move || drawer.get() == Some(Drawer::Projects)), move || {
        small_button("Open folder", format!("Open folder…  {}", app.keys(&MenuCommand::OpenProject)), icons::FOLDER_PLUS, move || app.scoped_add_project())
            .pin(None, Some(3.0), Some(6.0), None).bg(|| tokens().background)
    });
    foot.child(inset(projects_row));
    foot.child(drawer_body(ui, move || drawer.get() == Some(Drawer::Projects), view, move |inner| {
        col().each(groups, |group| group.key.clone(), move |group| project_group(ui, inner, extra, group))
            .child_if(memo(move || app.scoped_projects().is_empty()), move || note("No folders yet.", Some(("Open a folder…", std::rc::Rc::new(move || app.scoped_add_project())))))
            .child_if(memo(move || groups.with(Vec::is_empty) && app.chat_filter.with(filtering)), move || {
                note("No chats match this filter.", Some(("Show all chats", std::rc::Rc::new(move || app.filter_list(default_chat_filter())))))
            })
    }));

    // ---- all of it ----

    let drag = col().h(size::BAR).shrink(0.0).title_zone(Zone::Drag);
    drag.child_if(app.nightly, || row().fill().justify(Justify::End).click_through().child(night_sky()));
    let nav = col().role(Role::Group).label("Chats").children([
        drag,
        nav_rows(ui, scoped, narrowed, drawer),
        col().h(10.0).shrink(0.0),
        col().grow().h(0.0).child(view).child(at_foot(view)),
    ]);
    nav.child_if(memo(move || app.undo.with(Option::is_some)), move || {
        row().shrink(0.0).min_h(30.0).pad(20.0, 0.0).align(Align::Center).justify(Justify::Between).role(Role::Status).live(Say::Polite).appear(Appear::In, BASE).children([
            words(move || app.undo.with(|undo| undo.as_ref().map(|undo| undo.label.clone()).unwrap_or_default()), SMALL.body()).color(muted).one_line().min_w(0.0).shrink(1.0),
            Button::new("Undo").variant(Variant::Link).size(Size::Sm).on_click(move || app.take_undo()).el().visible(move || app.undo.with(|undo| undo.as_ref().is_some_and(|undo| undo.can_undo))),
        ])
    });
    nav.child(foot);

    // While the pointer or the keyboard is in the list, rows stay where they were drawn.
    let (over, keyed) = (nav.hovered(), nav.focused_by_key());
    effect(move || app.list_held.set(over.get() || keyed.get()));
    nav.on_event(move |event| {
        if let Event::Move(_) = event {
            app.list_moved();
        }
        false
    });
    // It slides in a little as it comes back; the room for it is there at once.
    let before = std::cell::Cell::new(shown.peek());
    effect(move || {
        let on = shown.get();
        if on && !before.replace(on) && app.settled.peek() && !reduced_motion() {
            nav.play(EASE.from(Motion::NONE.opacity(0.0).at(-8.0, 0.0), BASE));
        }
        before.set(on);
    });
    effect(move || if !shown.get() && keyed.peek() {
        app.focus_composer.update(|count| *count += 1);
    });
    FIRST.set(ui.first.peek().map(|first| (first, keyed)));
    menus::watch(ui);
    nav
}



/// New chat and search, with what narrows the list at the end of its row.
fn nav_rows(ui: Ui, scoped: Signal<Option<String>>, narrowed: Signal<bool>, drawer: Signal<Option<Drawer>>) -> El {
    let app = ui.app;
    let on_page = memo(move || {
        let active = app.active_tab_id.get();
        let in_view = app.remote_view.with(|view| view.as_ref().map(|view| view.sidebar_tabs.clone()));
        let tabs = in_view.unwrap_or_else(|| app.sidebar_tabs.get());
        tabs.iter().any(|tab| Some(&tab.id) == active.as_ref() && tab.error.is_none() && replaceable_draft(tab))
    });
    let key = |command: MenuCommand| move || app.keys(&command);
    let nav_button = |what: klein_look::icons::Icon, label: &'static str, keys: MenuCommand, lit: Option<Signal<bool>>, room: f32, act: Box<dyn Fn()>| {
        let e = wide(false, 30.0, PAD, 10.0, act, move |feel| {
            let on = move || lit.is_some_and(|lit| lit.get());
            vec![
                icon(what, 16.0).color(move || if feel.hover() || on() { tokens().foreground } else { tokens().secondary }),
                words(label, NAME).color(|| tokens().foreground).grow(),
                row().pad_each(0.0, 0.0, room, 0.0).child(words(key(keys), SMALL).color(muted)).opacity(move || if feel.hover() || feel.key() { 1.0 } else { 0.0 }),
            ]
        });
        let over = e.hovered();
        e.bg(move || if lit.is_some_and(|lit| lit.get()) { tokens().selected } else if over.get() { tokens().hover } else { Color::CLEAR })
    };
    let new = nav_button(icons::SQUARE_PEN, "New chat", MenuCommand::NewTab, Some(on_page), 0.0, Box::new(move || {
        let project = app.list_scope.peek();
        app.scoped_new_tab(project.as_deref());
    }));
    new.title(move || format!("New chat{}  {}", scoped.get().map(|name| format!(" in {name}")).unwrap_or_default(), app.keys(&MenuCommand::NewTab)));
    new.on_right_click(move |_| {
        _ = under(ui, new, menus::new_chat_in(app)).keyboard(true).open();
    });
    new.on_key(move |k| {
        let asks = k.down && (k.key == Key::F(10) && k.mods.shift || web_key(k) == "ContextMenu");
        if asks {
            _ = under(ui, new, menus::new_chat_in(app)).keyboard(true).open();
        }
        asks
    });
    ui.first.set(Some(new));

    let search = nav_button(icons::SEARCH, "Search", MenuCommand::Search, None, 20.0, Box::new(move || app.open_palette()));
    search.label("Search chats").title(move || format!("Search chats  {}", app.keys(&MenuCommand::Search)));
    let over = search.hovered();
    let line = col().child(search);
    line.child_if(memo(move || scoped.with(Option::is_some)), move || {
        words(move || scoped.get().unwrap_or_default(), SMALL.body()).color(muted).click_through().pin(None, Some(5.0), Some(32.0), None)
            .opacity(move || if over.get() { 0.0 } else { 1.0 })
    });
    let projects_open = memo(move || drawer.get() == Some(Drawer::Projects));
    let choice = memo(move || narrowed.get() || !menus::filters(app, projects_open.get(), || ()).is_empty());
    line.child_if(choice, move || {
        let open = signal(None::<Overlay>);
        let shutting = Shutting::default();
        let (closes, click, over) = (shutting.clone(), shutting.clone(), signal(false));
        let button = IconButton::painted("Filter chats", |_| icon(icons::LIST_FILTER, 14.0).color(|| tokens().secondary)).size(Size::Xs).expanded(move || open.get().is_some());
        let button = button.on_click(move || {
            if click.take() {
                return;
            }
            let Some(button) = ui.filter.peek() else { return };
            // A press of a key has no pointer on the button.
            let keyboard = !over.peek();
            let scope = move || _ = under(ui, button, menus::only_from(app)).keyboard(keyboard).open();
            let entries = untrack(|| menus::filters(app, projects_open.peek(), scope));
            open.set(Some(under(ui, button, entries).keyboard(keyboard).on_close({
                let closes = closes.clone();
                move || {
                    closes.closed();
                    open.set(None);
                }
            }).open()));
        });
        let e = button.el().title(move || if narrowed.get() { "Filtered" } else { "Filter" }.to_owned()).keep_focus();
        shutting.watch(e);
        e.on_hover(move |on| over.set(on));
        e.pin(None, Some(3.0), Some(6.0), None);
        ui.filter.set(Some(e));
        e.child_if(narrowed, || icon(icons::LIST_FILTER, 14.0).color(|| tokens().computer_accent_text).pin(Some(5.0), Some(5.0), None, None))
    });
    col().shrink(0.0).pad(INSET, 0.0).children([new, line])
}

/// A menu below a button of the list, and as wide as that.
fn under(ui: Ui, button: El, entries: Vec<klein_kit::Entry>) -> Menu {
    let at = button.bounds();
    let wide = ui.views.with_peek(|views| views.get(&Part::List).map_or(200.0, |view| view.bounds().w));
    Menu::new(At::Point(at.x, at.y + at.h + 4.0), entries).width(wide)
}

/// A row at the foot: text that opens upward.
/// As far from the sides of the list as every row.
fn inset(e: El) -> El {
    row().shrink(0.0).pad(INSET, 0.0).child(e.grow())
}

fn drawer_row(open: Option<Signal<bool>>, content: impl FnOnce(klein_kit::Feel) -> Vec<El>, act: impl Fn() + 'static) -> El {
    let button = wide(false, 30.0, PAD, 8.0, act, content);
    if let Some(open) = open {
        button.expanded(open);
    }
    row().shrink(0.0).radius(size::RADIUS_MD).align(Align::Center).child(button.grow())
}

/// Quiet words where there are no rows, and what one can do about it.
fn note(says: &'static str, act: Option<(&'static str, klein_kit::Act)>) -> El {
    let e = col().align(Align::Start).pad(PAD, 4.0).child(words(says, SMALL.body()).color(muted));
    if let Some((label, act)) = act {
        e.child(Button::new(label).variant(Variant::Link).size(Size::Sm).on_click(move || act()).el().min_h(24.0));
    }
    e
}

thread_local! {
    /// What moves with the list: told when its order changes, and only then.
    static GLIDING: std::cell::RefCell<Vec<El>> = const { std::cell::RefCell::new(vec![]) };
}

/// Glides to its new place when a chat's state moves it, and fades in where it wasn't before.
fn gliding(e: El) -> El {
    GLIDING.with(|all| all.borrow_mut().push(e));
    // The window may outlive what this thread kept.
    on_cleanup(move || _ = GLIDING.try_with(|all| all.borrow_mut().retain(|other| *other != e)));
    e
}

/// The chat on screen stays in view as it moves between shelves, unless the list was scrolled away from it. Rows glide to
/// where they belong, and those in sight are told to the app.
fn keep_in_view(ui: Ui, view: El, shown: Signal<bool>, order: Signal<HashMap<Part, Vec<Stop>>>) {
    let app = ui.app;
    let following = signal(true);
    let active = app.active_tab_id;
    let reveal = move || {
        if shown.peek() && following.peek() && let Some(id) = active.peek() {
            ui.show(Part::List, &id);
        }
    };
    effect(move || {
        active.get();
        shown.get();
        following.set(true);
        soon(reveal);
    });
    let look = {
        let waiting = std::rc::Rc::new(std::cell::Cell::new(false));
        move || {
            if waiting.replace(true) {
                return;
            }
            let waiting = waiting.clone();
            after(Duration::from_millis(50), move || {
                waiting.set(false);
                app.set_rows_in_sight(in_sight(ui));
            });
        }
    };
    let drawn = std::cell::Cell::new(false);
    let seen = look.clone();
    effect(move || {
        order.with(|_| ());
        if drawn.replace(true) && !ui.carried.with_peek(Option::is_some) && shown.peek() {
            GLIDING.with(|all| all.borrow().iter().for_each(|e| _ = e.glide_once(spring(SLIDE_MS as f32 / 1000.0))));
        }
        soon(reveal);
        seen();
    });
    let (at, size) = (view.scrolled(), view.measured());
    effect(move || {
        at.get();
        // Scrolled away from it by hand: then it need not stay in view.
        if let Some(row) = active.peek().and_then(|id| ui.el(Part::List, &id)) {
            let (row, seen) = (row.bounds(), view.bounds());
            if row.h > 0.0 {
                following.set(row.y + row.h > seen.y && row.y < seen.y + seen.h);
            }
        }
        look();
    });
    let look = move || app.set_rows_in_sight(in_sight(ui));
    effect(move || {
        size.get();
        after(Duration::from_millis(50), look);
    });
}

fn in_sight(ui: Ui) -> Vec<String> {
    let order = ui.order.peek();
    let mut all = vec![];
    for (zone, view) in ui.views.peek() {
        let seen = view.bounds();
        if seen.h <= 0.0 {
            continue;
        }
        for stop in order.get(&zone).into_iter().flatten() {
            let row = ui.el(zone, &stop.id).map(|row| row.bounds());
            if row.is_some_and(|row| row.y + row.h > seen.y - NEAR && row.y < seen.y + seen.h + NEAR) {
                all.push(stop.id.clone());
            }
        }
    }
    all
}

thread_local! {
    /// The button a list over the chat starts on, and whether the keyboard is in the list already.
    static FIRST: std::cell::Cell<Option<(El, Signal<bool>)>> = const { std::cell::Cell::new(None) };
}

/// Gives the list the keyboard, at its first button: it lies over the chat.
pub fn take_focus() {
    if let Some((first, _)) = FIRST.get().filter(|(_, inside)| !inside.peek()) {
        first.focus();
    }
}
