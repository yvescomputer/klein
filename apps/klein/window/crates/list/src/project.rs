//! A project at the list's foot: its name, and its chats under it.

use std::cell::Cell;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

use hayai::*;
use klein_app::ProjectMenu;
use klein_kit::{Kind, Tip, item_button};
use klein_look::{Type, icon, icons, mix, size, tokens, words};
use klein_model::shared::ipc::NO_PROJECT;
use klein_wire::{ProjectColor, ProjectIcon};

use crate::base::*;
use crate::data::{GroupData, PAGE};
use crate::row::chat_row;
use crate::strips::under_name;

/// A picture that wasn't there is asked for again after this long.
const RETRY: Duration = Duration::from_secs(5 * 60);

/// Nothing until it is found, or when there is none.
pub type Picture = Option<Arc<[u8]>>;

fn base64(text: &str) -> Option<Vec<u8>> {
    let value = |c: u8| match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    };
    let (mut out, mut bits, mut held) = (vec![], 0u32, 0);
    for c in text.bytes().filter(|c| *c != b'=' && !c.is_ascii_whitespace()) {
        bits = bits << 6 | u32::from(value(c)?);
        held += 6;
        if held >= 8 {
            held -= 8;
            out.push((bits >> held) as u8);
        }
    }
    Some(out)
}

/// The bytes of a `data:` address.
fn data_of(url: &str) -> Picture {
    let (head, body) = url.strip_prefix("data:")?.split_once(',')?;
    head.ends_with(";base64").then(|| base64(body)).flatten().map(Into::into)
}

fn picture(ui: Ui, id: &str, icon: Option<&ProjectIcon>) -> Signal<Picture> {
    let file = match icon {
        Some(ProjectIcon::Image(image)) => Some(image.file.clone()),
        _ => None,
    };
    // A new picture is another one, not the old one's answer.
    let key = file.as_ref().map_or_else(|| id.to_owned(), |file| format!("{id}:{file}"));
    // Main keeps them on disk, so looking once is enough.
    if let Some(known) = ui.pictures.with_peek(|all| all.get(&key).copied()) {
        return known;
    }
    let (found, keep) = untrack(|| scope(|| signal(None)));
    // It outlives the row that asked.
    std::mem::forget(keep);
    ui.pictures.update(|all| _ = all.insert(key.clone(), found));
    ui.app.project_avatar(id, file.as_deref()).then(move |answer| match answer.ok().flatten().as_deref().and_then(data_of) {
        Some(bytes) => found.set(Some(bytes)),
        None => {
            after(RETRY, move || ui.pictures.update(|all| _ = all.remove(&key)));
        }
    });
    found
}

/// The symbol or picture a project was given, else its repository owner's, else a folder. `across` is the symbol's size.
pub fn project_icon(ui: Ui, id: &str, color: &ProjectColor, icon_of: Option<&ProjectIcon>, across: f32, quiet: bool) -> El {
    let color = color.clone();
    let ink = move || if quiet { tokens().muted } else { mix(project_color(&color), 0.70, tokens().muted) };
    let symbol = match icon_of {
        Some(ProjectIcon::Symbol(symbol)) => {
            let name: String = symbol.name.as_str().split('-').map(|part| part[..1].to_uppercase() + &part[1..]).collect();
            icons::by_name(&name)
        }
        _ => None,
    };
    let e = row().center().size(16.0, 16.0).shrink(0.0);
    if let Some(symbol) = symbol {
        return e.child(icon(symbol, across).color(ink));
    }
    let found = picture(ui, id, icon_of);
    let there = memo(move || found.with(Option::is_some));
    e.swap(there, move |there| {
        if there {
            image(found.peek().unwrap_or_default()).size(16.0, 16.0).radius(size::RADIUS_SM).border(1.0, || mix(tokens().foreground, 0.10, Color::CLEAR))
        } else {
            icon(icons::FOLDER, across).color(ink.clone())
        }
    })
}

/// How many more a project shows than it does at first, by its key.
pub type Extra = Signal<HashMap<String, usize>>;

pub fn project_group(ui: Ui, view: El, extra: Extra, data: Signal<GroupData>) -> El {
    let app = ui.app;
    let first = data.peek();
    let (key, project) = (first.key.clone(), first.project_id.clone());
    let real = first.path.is_some();
    let listed = memo(move || data.with(|data| !data.folded && data.count > 0));
    let outer = col();
    effect(move || _ = outer.pad_each(0.0, data.with(|data| data.room), 0.0, 0.0));

    let group = col().radius(size::RADIUS_MD).role(Role::Group).label(memo(move || data.with(|data| data.name.clone())));
    let head = row().align(Align::Center);
    let (over, keyed) = (head.hovered(), head.focused_by_key());
    let own = key.clone();
    let menu = memo(move || app.project_menu.with(|menu| menu.as_ref().is_some_and(|menu| menu.project_id == own)));
    let near = memo(move || over.get() || keyed.get());

    // ---- its name ----

    let (own, id) = (project.clone(), project.clone());
    let about = memo(move || data.with(|data| GroupData { rows: vec![], room: 0.0, hidden: 0, fewer: false, ..data.clone() }));
    let button = item_button(Kind::Trigger, false, move || {
        if about.peek().count == 0 { app.scoped_new_tab(Some(&own)) } else { app.toggle_collapse(&own) }
    }, |_| vec![]);
    button.grow().min_w(0.0).min_h(30.0).pad(PAD, 5.0).keep_focus().child(row().grow().min_w(0.0).h(20.0).align(Align::Center).gap(10.0).dynamic(move || {
        about.with(|said| {
            let idle = said.count == 0;
            let mut all = vec![];
            if let Some((color, own)) = &said.look {
                all.push(project_icon(ui, &id, color, own.as_ref(), 14.0, true));
            }
            all.push(name(said.name.clone(), NAME, move || if idle { tokens().muted } else { tokens().foreground }));
            let quiet = || tokens().muted;
            if let Some(server) = &said.server {
                all.push(icon(icons::SERVER, 12.0).color(quiet).role(Role::Image).label(format!("On {server}")));
            }
            if said.pinned {
                all.push(icon(icons::PIN, 12.0).color(quiet).role(Role::Image).label("Pinned"));
            }
            if said.command {
                all.push(dot(5.0, || tokens().green).role(Role::Image).label("A command is running").title("A command from Run is still running here"));
            }
            all.push(col().grow());
            if let Some(kind) = said.attention {
                all.push(words(kind.label(), Type::new(size::TEXT_META, 20.0).tabular()).shrink(0.0).color(move || if kind.is_waiting() { tokens().amber } else if kind == klein_model::attention::Attention::Failed { tokens().rose } else { tokens().muted }));
            } else if !idle {
                let count = if said.folded && said.running > 0 { format!("{} working", said.running) } else { said.count.to_string() };
                all.push(words(count, Type::new(size::TEXT_META, 20.0).tabular()).shrink(0.0).color(quiet).opacity(move || if near.get() { 0.0 } else { 1.0 }));
            }
            all
        })
    }));
    effect(move || about.with(|said| {
        if said.count == 0 {
            button.label(format!("New chat in {}", said.name));
            button.semantics(|s| s.expanded = None);
        } else {
            button.semantics(|s| (s.label, s.expanded) = (None, Some(!said.folded)));
        }
    }));
    button.title(memo(move || about.with(|said| match &said.path {
        _ if said.count > 0 => said.title.clone(),
        Some(path) => format!("New chat in {path}"),
        None => format!("New chat in {}", said.name),
    })));
    let open_menu = {
        let id = key.clone();
        move |x: f32, y: f32| app.project_menu.set(Some(ProjectMenu { project_id: id.clone(), x: x.into(), y: y.into() }))
    };
    if real {
        let open = open_menu.clone();
        button.on_right_click(move |p| open(p.wx, p.wy));
        button.on_key(move |k| {
            let asks = k.down && (k.key == Key::F(10) && k.mods.shift || web_key(k) == "ContextMenu");
            if asks {
                let at = button.bounds();
                open_menu(at.x + 12.0, at.y + at.h);
            }
            asks
        });
    }
    let plus = {
        let (name, id) = (first.name.clone(), project.clone());
        small_button(format!("New chat in {name}"), format!("New chat in {name}"), icons::PLUS, move || app.scoped_new_tab(Some(&id)))
    };
    head.children([button, plus.pin(None, Some(3.0), Some(6.0), None).opacity(move || if near.get() || menu.get() { 1.0 } else { 0.0 })]);

    // ---- dragging ----

    let own = key.clone();
    let accepts = memo(move || match ui.carried.get() {
        Some(Carried::Chat(id)) => can_join(ui, &id, &own),
        _ => false,
    });
    let own = key.clone();
    let over_group = group.drop_target(move |cargo: &ChatCargo, _| if can_join(ui, &cargo.0, &own) { join(ui, &cargo.0, &own) });
    let lit = memo(move || over_group.get() && accepts.get());
    group.bg(move || if lit.get() { tokens().selected } else { Color::CLEAR });
    if real {
        let (own, look) = (key.clone(), data);
        let going = head.drag_source(move || ProjectCargo(own.clone()), move || {
            row().h(30.0).align(Align::Center).pad(PAD, 0.0).radius(size::RADIUS_MD).bg(|| tokens().hover).opacity(0.8)
                .child(words(look.with_peek(|data| data.name.clone()), NAME).color(|| tokens().foreground))
        });
        let (own, mine) = (key.clone(), Cell::new(false));
        effect(move || {
            if going.get() {
                mine.set(true);
                ui.carried.set(Some(Carried::Project(own.clone())));
            } else if mine.replace(false) {
                ui.carried.set(None);
            }
        });
    }

    // ---- its chats ----

    group.child(head.sticky(0.0).z(3)).child(under_name(view, group));
    let (list_name, more_name) = (first.name.clone(), first.name);
    group.child_if(listed, move || {
        col().role(Role::TabList).arrow_keys(Arrows::Column).label(list_name.clone())
            .each(move || data.with(|data| data.rows.clone()), |row| row.id.clone(), move |row| chat_row(ui, Part::Drawer, 26.0, row))
    });
    let own = key.clone();
    group.child_if(move || data.with(|data| data.hidden > 0 || data.fewer), move || {
        let (own, name, other) = (own.clone(), more_name.clone(), more_name.clone());
        let hidden = memo(move || data.with(|data| data.hidden));
        let act = move || {
            let more = hidden.peek() > 0;
            extra.update(|extra| {
                let at = extra.entry(own.clone()).or_default();
                *at = if more { *at + PAGE } else { 0 };
            });
        };
        more_button(26.0, move || if hidden.get() > 0 { format!("{} more", hidden.get()) } else { "Show fewer".into() }, act)
            .expanded(move || hidden.get() == 0)
            .label(move || if hidden.get() > 0 { format!("{} more in {name}", hidden.get()) } else { format!("Show fewer in {other}") })
    });

    // While a project is carried, each half of a group is a place to put it: before, or after.
    let here = key.clone();
    let places = memo(move || match ui.carried.get() {
        Some(Carried::Project(id)) => id != here && real && same_kind(ui, &id, &here),
        _ => false,
    });
    outer.child(group);
    outer.child_if(places, move || {
        let half = |after: bool| {
            let own = key.clone();
            let e = col().grow().h(0.0);
            let over = e.drop_target(move |cargo: &ProjectCargo, _| app.drop_project(&cargo.0, &own, after));
            let line = col().h(2.0).radius(1.0).bg(move || if over.get() { tokens().accent } else { Color::CLEAR });
            e.child(if after { line.pin(Some(PAD), None, Some(PAD), Some(-1.0)) } else { line.pin(Some(PAD), Some(-2.0), Some(PAD), None) })
        };
        let cover = col().children([half(false), half(true)]);
        effect(move || _ = cover.pin(Some(0.0), Some(data.with(|data| data.room)), Some(0.0), Some(0.0)));
        cover
    });
    outer
}

/// A quiet row that shows more of a list.
pub fn more_button(room: f32, says: impl Fn() -> String + 'static, act: impl Fn() + 'static) -> El {
    wide(false, 30.0, PAD + room, 8.0, act, move |feel| {
        vec![words(says, SMALL).color(move || if feel.hover() { tokens().foreground } else { tokens().muted })]
    })
}

fn same_kind(ui: Ui, a: &str, b: &str) -> bool {
    let pinned = |id: &str| ui.app.scoped_projects().iter().any(|project| project.pinned == Some(true) && klein_model::project_groups::group_of(&project.id) == id);
    pinned(a) == pinned(b)
}

/// A chat without a project can be put into one on this computer.
fn can_join(ui: Ui, chat: &str, project: &str) -> bool {
    let free = ui.app.list.with(|list| list.all.iter().any(|tab| tab.id == chat && tab.project_id == NO_PROJECT));
    free && ui.app.remote_view.with(Option::is_none)
        && ui.app.scoped_projects().iter().any(|entry| entry.id == project && entry.connection_id.is_none())
}

fn join(ui: Ui, chat: &str, project: &str) {
    let (tab, saved) = ui.app.list.with_peek(|list| {
        let tab = list.all.iter().find(|tab| tab.id == chat).cloned();
        (tab, list.saved.contains_key(chat))
    });
    if let Some(tab) = tab {
        ui.app.move_to_project(Some(tab.id.as_str()).filter(|_| !saved), tab.chat_id.as_deref(), project);
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_picture_comes_out_of_its_address() {
        assert_eq!(super::data_of("data:image/png;base64,aGVsbG8=").as_deref(), Some(&b"hello"[..]));
        assert_eq!(super::data_of("data:image/png;base64,a*b"), None);
        assert_eq!(super::data_of("https://example.com/a.png"), None);
    }
}
