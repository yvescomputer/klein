//! Where a new chat will run, tucked behind the composer like a tab: its folder, its computer and a worktree.

use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::icons::{self, Icon};
use klein_look::motion::{Appear, FAST, Moves};
use klein_look::surface::menu_surface;
use klein_look::{icon, *};
use klein_model::machine_status::machine_line;
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::state::{connection_status_text, shorten_path};
use klein_wire::*;
use std::cell::{Cell, RefCell};
use std::rc::Rc;

use crate::controls::Opener;
use crate::state::*;

const UI: Type = Type::new(size::TEXT_UI, 20.0);
const META: Type = Type::new(size::TEXT_META, 18.0);
/// Before a folder the server offers that isn't a project yet.
const OFFERED: &str = "server-folder:";

#[derive(Clone, PartialEq, Default)]
struct Row {
    id: String,
    label: String,
    sub: Option<String>,
    status: Option<(Conn, String)>,
    pinned: bool,
}
#[derive(Clone)]
struct Foot {
    label: String,
    icon: Icon,
    act: Rc<dyn Fn()>,
}

struct Pick {
    purpose: &'static str,
    label: Signal<String>,
    unset: Signal<bool>,
    away: Signal<bool>,
    tip: Signal<String>,
    mark: Signal<u8>,
    marks: fn(u8) -> Icon,
    rows: Signal<Vec<Row>>,
    picked: Signal<String>,
    none: Signal<String>,
    search: bool,
    feet: Rc<dyn Fn() -> Vec<Foot>>,
    opens: Rc<dyn Fn()>,
    choose: Rc<dyn Fn(&str)>,
}

/// Those with the words in their name, or when none has, in the line below: folders share most of their path.
fn matching(rows: &[Row], query: &str) -> Vec<Row> {
    let needle = query.trim().to_lowercase();
    if needle.is_empty() {
        return rows.to_vec();
    }
    let named: Vec<Row> = rows.iter().filter(|r| r.label.to_lowercase().contains(&needle)).cloned().collect();
    if !named.is_empty() {
        return named;
    }
    rows.iter().filter(|r| r.sub.as_ref().is_some_and(|s| s.to_lowercase().contains(&needle))).cloned().collect()
}

/// One button of the tray, as they all look.
fn item(open: Signal<bool>, act: impl Fn() + 'static, away: Signal<bool>, content: impl FnOnce(Signal<Color>, Signal<Color>) -> Vec<El>) -> El {
    let (ink, mark) = (signal(Color::CLEAR), signal(Color::CLEAR));
    let e = item_button(Kind::Trigger, false, act, |feel| {
        effect(move || {
            let t = tokens();
            ink.set(if away.get() || feel.hover() || open.get() { t.foreground } else { t.exact.foreground.fade(0.78).into() });
            mark.set(if away.get() { t.accent } else { t.muted });
        });
        content(ink, mark)
    });
    let over = e.hovered();
    e.h(32.0).radius(size::TAB_ROW_RADIUS - 1.0).pad(10.0, 0.0).gap(8.0).min_w(0.0).bg(move || if over.get() || open.get() { tokens().faint } else { Color::CLEAR })
}

fn picker(c: Ctx, p: Pick) -> El {
    let opener = Opener::new();
    let (label, unset, away, mark, marks, open) = (p.label, p.unset, p.away, p.mark, p.marks, opener.open);
    let p = Rc::new(p);
    let anchor: Signal<Option<El>> = signal(None);
    let toggle = {
        let p = p.clone();
        move || {
            if opener.spent() {
                return;
            }
            if open.peek() {
                return opener.close();
            }
            let Some(anchor) = anchor.peek() else { return };
            (p.opens)();
            opener.shown(list(c, anchor, opener, p.clone()));
        }
    };
    let e = item(open, toggle, away, |ink, tint| {
        let weight = memo(move || away.get());
        vec![
            row().shrink(0.0).swap(mark, move |m| icon(marks(m), 14.0).color(tint)),
            row().min_w(0.0).swap(weight, move |w| words(label, UI.weight(if w { 500.0 } else { 400.0 })).color(ink).one_line().ellipsis(Ellipsis::End).min_w(0.0)),
            // Two pixels nearer to the name than the icon is.
            col().size(10.0, 12.0).shrink(0.0).child(icon(icons::CHEVRON_DOWN, 12.0).color(|| tokens().muted).opacity(0.7).pin(Some(-2.0), Some(0.0), None, None)),
        ]
    });
    anchor.set(Some(e));
    opener.watch(e);
    // Chosen some other way: the list has nothing left to answer.
    let (picked, first) = (p.picked, Cell::new(true));
    effect(move || {
        picked.get();
        if !first.replace(false) && open.peek() {
            untrack(|| opener.close());
        }
    });
    let purpose = p.purpose;
    e.expanded(open).label(move || if unset.get() { label.get() } else { format!("{purpose}: {}", label.get()) }).title(p.tip)
}

fn option_row(inside: Vec<El>, on: impl Fn() -> bool + 'static, act: impl Fn() + 'static) -> El {
    let e = row().align(Align::Center).gap(10.0).min_h(32.0).pad(10.0, 6.0).radius(size::MENU_ROW_RADIUS).shrink(0.0).cursor(Cursor::Hand).focusable().focus_ring(false).on_click(act);
    let (over, held) = (e.hovered(), e.focused());
    e.bg(move || if on() || over.get() || held.get() { tokens().row_highlight } else { Color::CLEAR }).children(inside)
}
fn texts(label: &str, sub: Option<&str>) -> El {
    col().gap(1.0).grow().min_w(0.0)
        .child(words(label.to_owned(), Type::new(size::TEXT_UI, 17.55)).color(|| tokens().foreground).one_line().ellipsis(Ellipsis::End))
        .children(sub.map(|s| facts_line(s.to_owned(), META, || tokens().muted)))
}

/// The list over or under its button.
fn list(c: Ctx, anchor: El, opener: Opener, p: Rc<Pick>) -> Overlay {
    let natural = signal(0.0f32);
    let most = signal(f32::MAX);
    let place = move |r: Room| {
        let (a, (w, h)) = (r.anchor, r.size);
        let (above, under) = (a.y - 12.0 - 6.0, r.window.1 - a.y - a.h - 12.0 - 6.0);
        let up = above >= natural.get() || above >= under;
        most.set(if up { above } else { under }.max(0.0).floor());
        (a.x.min(r.window.0 - 12.0 - w).max(12.0), if up { a.y - 6.0 - h } else { a.y + a.h + 6.0 })
    };
    Popover::new(At::El(anchor), place).no_focus().on_close(move || {
        opener.gone();
        if !anchor.is_focused() && !c.field.is_focused() {
            anchor.focus();
        }
    }).open(move |_| {
        let query = signal(String::new());
        let all = p.rows;
        let shown = memo(move || all.with(|a| query.with(|q| matching(a, q))));
        let searches = p.search && !all.with_peek(Vec::is_empty);
        let first = memo(move || if query.with(|q| q.trim().is_empty()) { None } else { shown.with(|s| s.first().map(|r| r.id.clone())) });
        let choose = {
            let p = p.clone();
            Rc::new(move |id: &str| {
                opener.close();
                (p.choose)(id);
                c.back_to_prompt();
            })
        };
        // What the arrows go through, in the order it stands.
        let stops: Rc<RefCell<Vec<(String, El)>>> = Rc::default();
        let (picked, pick, held) = (p.picked, choose.clone(), stops.clone());
        let rows = col().gap(2.0).each(shown, |r| r.id.clone(), move |r| {
            let now = r.peek();
            let (id, mine, lit) = (now.id.clone(), now.id.clone(), now.id.clone());
            let selected = memo(move || picked.with(|p| *p == mine));
            let pick = pick.clone();
            let mut inside: Vec<El> = now.status.iter().map(|(s, _)| col().center().w(14.0).shrink(0.0).child(conn_dot(*s).size(5.0, 5.0))).collect();
            inside.push(texts(&now.label, now.sub.as_deref()));
            if now.pinned {
                inside.push(icon(icons::PIN, 12.0).color(|| tokens().muted).shrink(0.0).role(Role::Image).label("Pinned").title("Pinned"));
            }
            inside.push(row().shrink(0.0).child_if(selected, || icon(icons::CHECK, 14.0).color(|| tokens().foreground)));
            let e = option_row(inside, move || first.with(|f| f.as_ref() == Some(&lit)), move || pick(&id)).role(Role::ListItem).label(match &now.sub {
                Some(sub) => format!("{} {sub}", now.label),
                None => now.label.clone(),
            }).selected(selected);
            if let Some((_, says)) = &now.status {
                e.describe(says.clone());
            }
            held.borrow_mut().retain(|(k, _)| *k != now.id);
            held.borrow_mut().push((now.id, e));
            e
        });
        let s = scroller(rows, Bar::MENU);
        let (none, purpose) = (p.none, p.purpose);
        s.el.shrink(1.0).min_h(0.0).role(Role::List).label(purpose);
        let field = TextField::new(query).inline().typed(UI).label("Search folders").hint("Search folders").plain_hint().el().role(Role::ComboBox);
        // The field stays where it is while rows come and go.
        let (tall, was) = (s.el.measured(), Cell::new(false));
        effect(move || {
            let full = query.with(|q| !q.is_empty());
            s.view.scroll_to(None, Some(0.0), false);
            if was.replace(full) != full {
                s.el.h(if full { Len::Px(tall.peek().1) } else { Len::Auto });
            }
        });
        let feet: Vec<El> = (p.feet)().into_iter().map(|f| {
            option_row(vec![icon(f.icon, 16.0).color(|| tokens().muted).shrink(0.0), texts(&f.label, None)], || false, move || {
                opener.close();
                (f.act)();
            }).role(Role::Button).label(f.label.clone())
        }).collect();
        let list_all = {
            let (stops, feet) = (stops.clone(), feet.clone());
            move || {
                let stops = stops.borrow();
                let mut out: Vec<El> = shown.with_peek(|s| s.iter().filter_map(|r| stops.iter().find(|(k, _)| *k == r.id).map(|(_, e)| *e)).collect());
                out.extend(&feet);
                out
            }
        };
        let inside = col().pad(6.0, 6.0).min_h(0.0).shrink(1.0);
        if searches {
            inside.child(col().shrink(0.0).pad_each(0.0, 0.0, 0.0, 4.0).child(field.h(32.0).pad(10.0, 6.0)));
        }
        inside.child(s.el);
        inside.child(col().child_if(move || searches && shown.with(Vec::is_empty), || words("No folder matches", META).color(|| tokens().muted).pad_each(8.0, 6.0, 8.0, 8.0).role(Role::Status)));
        inside.child(col().shrink(0.0).swap(move || all.with(Vec::is_empty), move |empty| if empty {
            words(none, META).color(|| tokens().muted).pad_each(8.0, 6.0, 8.0, 8.0)
        } else {
            col().pad(10.0, 6.0).child(col().h(1.0).bg(|| tokens().hairline))
        }));
        inside.children(feet);
        let start = list_all.clone();
        after(std::time::Duration::ZERO, move || if searches { _ = field.focus() } else {
            let all = start();
            let at = shown.with_peek(|s| s.iter().position(|r| picked.with_peek(|p| *p == r.id))).unwrap_or(0);
            if let Some(e) = all.get(at) {
                e.focus();
            }
        });
        let panel = menu_surface().w(280.0).child(inside).role(Role::Dialog).label(purpose).appear_sharp(Appear::Pop, FAST).on_key(move |k| {
            if !k.down {
                return false;
            }
            let typing = searches && field.is_focused();
            if typing && k.key == Key::Enter {
                if let Some(id) = first.peek() {
                    choose(&id);
                }
                return true;
            }
            if typing && k.key == Key::Escape && !query.with_peek(String::is_empty) {
                query.set(String::new());
                return true;
            }
            let all = list_all();
            let at = all.iter().position(|e| e.is_focused());
            let go = |i: usize| if let Some(e) = all.get(i) { _ = e.focus().reveal() };
            match k.key {
                Key::Down => go(at.map_or(0, |i| (i + 1) % all.len().max(1))),
                Key::Up => go(at.map_or(all.len().saturating_sub(1), |i| (i + all.len() - 1) % all.len())),
                Key::Home if !typing => go(0),
                Key::End if !typing => go(all.len().saturating_sub(1)),
                Key::Enter | Key::Space if at.is_some() => return false,
                Key::Tab => opener.close(),
                // Typing on a row goes to the field.
                _ if searches && !typing && !k.mods.ctrl && !k.mods.alt && !k.mods.meta => match (&k.key, &k.text) {
                    (Key::Backspace, _) => {
                        field.focus();
                        query.update(|q| _ = q.pop());
                    }
                    (_, Some(text)) if !text.chars().all(char::is_control) => {
                        field.focus();
                        query.update(|q| q.push_str(text));
                    }
                    _ => return false,
                },
                _ => return false,
            }
            true
        });
        let (high, seen, whole) = (panel.measured(), s.view.measured(), s.view.content_size());
        effect(move || natural.set(high.get().1 - seen.get().1 + whole.get().1.max(seen.get().1)));
        effect(move || {
            panel.max_h(most.get());
            inside.max_h(most.get());
        });
        panel
    })
}

pub(crate) fn conn(connection: &ConnectionInfo) -> Conn {
    match connection.status {
        ConnectionStatus::Connected => Conn::Connected,
        ConnectionStatus::Connecting | ConnectionStatus::Reconnecting => Conn::Connecting,
        ConnectionStatus::Blocked => Conn::Blocked,
        _ => Conn::Closed { error: connection.error.is_some() },
    }
}

pub(crate) fn wants_worktree(app: App, tab: &klein_model::state::Tab) -> bool {
    tab.project_id != NO_PROJECT && tab.isolate.unwrap_or_else(|| app.settings.with(|s| s.worktree_by_default))
}

pub(crate) fn tray(c: Ctx) -> El {
    let app = c.app;
    let recent = signal(Vec::<String>::new());
    let at = memo(move || c.view.with(|v| (v.connection_id.clone(), v.project_id.clone())));
    let remote = memo(move || {
        let id = at.get().0;
        app.connections.with(|all| all.iter().find(|x| x.id == id && x.kind == ConnectionInfoKind::Remote).map(|x| x.label.clone()))
    });
    let local = memo(move || at.with(|a| a.0 == LOCAL_CONNECTION_ID));
    let projectless = memo(move || at.with(|a| a.0 == LOCAL_CONNECTION_ID && a.1 == NO_PROJECT));
    // Only folders on the machine the chat will run on.
    let here = memo(move || {
        let own = remote.with(Option::is_some).then(|| at.get().0);
        app.projects.with(|all| all.iter().filter(|p| p.connection_id == own).cloned().collect::<Vec<Project>>())
    });
    let project = memo(move || at.with(|a| here.with(|all| all.iter().find(|p| p.id == a.1).cloned())));
    let several = memo(move || !local.get() || app.connections.with(|all| all.iter().any(|x| x.kind == ConnectionInfoKind::Remote)));
    let path = move |p: &Project| if remote.with(Option::is_some) { p.path.clone() } else { app.home_dir.with(|h| shorten_path(&p.path, h)) };
    let folders = memo(move || {
        let mut all = here.get();
        // As it was when the list opened: a row never moves under the pointer. Pinned ones stay on top.
        recent.with(|r| all.sort_by_key(|p| (p.pinned != Some(true), r.iter().position(|id| *id == p.id).unwrap_or(r.len()))));
        let mut rows: Vec<Row> = all.iter().map(|p| Row { id: p.id.clone(), label: p.name.clone(), sub: Some(path(p)), pinned: p.pinned == Some(true), ..Row::default() }).collect();
        if remote.with(Option::is_some) {
            app.server_folders.with(|s| for f in s.get(&at.get().0).into_iter().flat_map(|f| f.iter()).filter(|f| !all.iter().any(|p| p.path == f.path)) {
                rows.push(Row { id: format!("{OFFERED}{}", f.path), label: f.name.clone(), sub: Some(f.path.clone()), ..Row::default() });
            });
        }
        rows
    });
    let machines = move || app.show_machines(None, None);
    let no = signal(false);
    let folder = picker(c, Pick {
        purpose: "Folder",
        label: memo(move || project.with(|p| p.as_ref().map(|p| p.name.clone())).unwrap_or_else(|| if projectless.get() { "Add folder" } else { "Choose a folder" }.into())),
        unset: memo(move || project.with(Option::is_none)),
        away: no,
        tip: memo(move || project.with(|p| p.as_ref().map(path)).unwrap_or_else(|| if projectless.get() { "Optional. Without one, Klein makes a folder for this chat.".into() } else { String::new() })),
        mark: memo(move || u8::from(projectless.get())),
        marks: |m| if m == 1 { icons::FOLDER_PLUS } else { icons::FOLDER },
        rows: folders,
        picked: memo(move || at.get().1),
        none: memo(move || if remote.with(Option::is_some) { "No folders on this server yet" } else { "No folders yet" }.to_owned()),
        search: true,
        feet: Rc::new(move || {
            let browse = match remote.peek() {
                Some(name) => Foot { label: format!("Browse {name}\u{2026}"), icon: icons::FOLDER_SEARCH, act: Rc::new(move || app.scoped_add_project()) },
                None => Foot { label: "Open folder\u{2026}".into(), icon: icons::PLUS, act: Rc::new(move || app.scoped_add_project()) },
            };
            let mut feet = vec![browse];
            // With one computer there is nothing to choose: this list says how to get another.
            if !several.peek() {
                feet.push(Foot { label: "Use another computer\u{2026}".into(), icon: icons::SERVER, act: Rc::new(machines) });
            }
            feet
        }),
        opens: Rc::new(move || recent.set(app.recent_project_ids())),
        choose: Rc::new(move |id| match id.strip_prefix(OFFERED) {
            Some(path) => app.add_server_folder(&c.id(), path),
            None => app.scoped_pick_project(id),
        }),
    });
    let computers = move || picker(c, Pick {
        purpose: "Computer",
        label: memo(move || remote.get().unwrap_or_else(|| "This computer".into())),
        unset: no,
        away: memo(move || remote.with(Option::is_some)),
        tip: memo(move || remote.get().unwrap_or_else(|| "This computer".into())),
        mark: memo(move || u8::from(remote.with(Option::is_some))),
        marks: |m| if m == 1 { icons::SERVER } else { icons::LAPTOP },
        rows: memo(move || app.connections.with(|all| app.machines.with(|m| all.iter().map(|x| {
            let machine = m.machines.iter().find(|m| m.connection.id == x.id && m.health.is_some());
            let sub = machine.map(machine_line).or_else(|| Some(match x.kind {
                ConnectionInfoKind::Remote if x.status == ConnectionStatus::Connected => x.url.clone().unwrap_or_else(|| "Connected".into()),
                ConnectionInfoKind::Remote => connection_status_text(x).to_owned(),
                // "This computer" above; its name on the network below.
                _ => x.label.clone(),
            }));
            Row { id: x.id.clone(), label: if x.kind == ConnectionInfoKind::Remote { x.label.clone() } else { "This computer".into() }, sub, status: Some((conn(x), x.status.as_str().to_owned())), pinned: false }
        }).collect::<Vec<_>>()))),
        picked: memo(move || at.get().0),
        none: signal(String::new()),
        search: false,
        feet: Rc::new(move || vec![Foot { label: "Manage computers\u{2026}".into(), icon: icons::SERVER, act: Rc::new(machines) }]),
        opens: Rc::new(|| ()),
        choose: Rc::new(move |id| app.pick_connection(id)),
    });
    let worktree = memo(move || c.tab.head.with(|t| wants_worktree(app, t)));
    let can_have = memo(move || project.with(Option::is_some) && (if local.get() { app.git_info().is_some() && app.worktree_blocked().is_none() } else { at.with(|a| app.machines.with(|m| m.machines.iter().any(|m| m.connection.id == a.0 && m.health.as_ref().is_some_and(|h| h.compute)))) }));
    let line = row().align(Align::Center).gap(0.0).pad_each(5.0, 5.0, 5.0, 4.0).min_w(0.0);
    // Over a picture it ends at the box, and has one more at the foot.
    effect(move || _ = line.pad_each(5.0, 5.0, 5.0, if crate::over_picture(app) { 5.0 } else { 4.0 }));
    let wide = line.measured();
    let tight = memo(move || wide.get().0 > 0.0 && wide.get().0 < 410.0);
    let slim = move |e: El, first: bool| {
        effect(move || {
            e.pad(if tight.get() { 6.0 } else { 10.0 }, 0.0).gap(if tight.get() { 4.0 } else { 8.0 });
            let all = wide.get().0;
            if all > 0.0 {
                e.max_w(if first { all.min(360.0) } else { all * 0.4 });
            }
        });
        if first { e.min_w(72.0) } else { e }
    };
    // The button that takes the folder away stands right at it; the others are apart.
    let apart = |e: El| row().shrink(0.0).pad_each(4.0, 0.0, 0.0, 0.0).child(e);
    line.child(slim(folder, true))
        .child_if(move || local.get() && project.with(Option::is_some), move || {
            let name = move || format!("Remove folder {}", project.with(|p| p.as_ref().map_or_else(String::new, |p| p.name.clone())));
            IconButton::painted(name, |ink| icon(icons::X, 14.0).color(ink)).size(Size::Sm).tip("Remove folder").on_click(move || {
                app.scoped_pick_project(NO_PROJECT);
                c.back_to_prompt();
            }).el()
        })
        .child_if(several, move || apart(slim(computers(), false)))
        .child_if(can_have, move || {
            let e = item(no, move || app.choose_worktree(&c.id(), !worktree.peek()), no, |ink, mark| vec![
                icon(icons::GIT_BRANCH, 14.0).color(mark).shrink(0.0),
                words(move || if worktree.get() { "Worktree" } else { "No worktree" }.to_owned(), UI).color(ink).one_line(),
            ]);
            apart(slim(e.selected(worktree).title(move || if worktree.get() { "The chat works in its own git worktree" } else { "The chat works right in the folder" }.to_owned()), false))
        })
}
