//! The Files tab: the folder of the chat as a tree, and a field that finds in it.

use std::cell::{Cell, RefCell};
use std::collections::HashSet;
use std::rc::Rc;

use hayai::*;
use klein_app::App;
use klein_kit::{Bar, TextField, Tip, beside_bars, scrollbar};
use klein_look::icons::{self, Icon};
use klein_look::motion::{EASE, FAST, eased};
use klein_look::{Type, size, tokens, words};
use klein_model::files_tree::{TreeNode, build_tree, file_glyph, file_name, filter_paths, visible_rows};
use klein_model::panel_surfaces::{PanelAction, Surface};
use klein_wire::DirTarget;

use crate::parts::*;

/// The most files a filter shows.
const LIMIT: usize = 200;

pub fn glyph(path: &str) -> Icon {
    match file_glyph(path) {
        "Image" => icons::IMAGE,
        "FileText" => icons::FILE_TEXT,
        _ => icons::FILE,
    }
}

#[derive(Clone, PartialEq)]
struct Row {
    name: String,
    path: String,
    folder: bool,
    level: usize,
    place: (usize, usize),
}

/// The rows on screen, so that the arrows can go from one to the next.
type Places = Rc<RefCell<Vec<(String, El)>>>;
fn place_of(places: &Places, path: &str) -> Option<El> {
    places.borrow().iter().find(|(own, _)| own == path).map(|(_, row)| *row)
}
fn keep_place(places: &Places, path: &str, row: El) {
    places.borrow_mut().push((path.to_owned(), row));
    let places = places.clone();
    on_cleanup(move || places.borrow_mut().retain(|(_, other)| *other != row));
}

pub fn files(app: App, target: DirTarget) -> El {
    let (listed, cut, error) = (signal(None::<Rc<Vec<String>>>), signal(false), signal(None::<String>));
    let (query, reload, cursor) = (signal(String::new()), signal(0u32), signal(0usize));
    let expanded = signal(HashSet::<String>::new());

    let asked = Rc::new(Cell::new(0u64));
    let gone = asked.clone();
    on_cleanup(move || gone.set(u64::MAX));
    effect(move || {
        (app.side_version(), reload.get());
        let turn = asked.get() + 1;
        asked.set(turn);
        let asked = asked.clone();
        app.list_all_files(&target).then(move |list| {
            if asked.get() != turn {
                return;
            }
            match list {
                Ok(list) => {
                    listed.set(Some(Rc::new(list.files)));
                    cut.set(list.truncated);
                    error.set(None);
                }
                Err(why) => error.set(Some(why)),
            }
        });
    });

    // The file in front shows in the tree: its folders open.
    let selected = memo(move || {
        app.active_panel.with(|panel| match panel.active_surface() {
            Some(Surface::File { path, .. }) => Some(path.clone()),
            _ => None,
        })
    });
    effect(move || {
        let Some(path) = selected.get() else { return };
        let folders: Vec<String> = path.match_indices('/').map(|(at, _)| path[..at].to_owned()).collect();
        if untrack(|| expanded.with(|open| folders.iter().any(|folder| !open.contains(folder)))) {
            expanded.update(|open| open.extend(folders));
        }
    });

    let tree = memo(move || Whole(listed.get().map(|files| Rc::new(build_tree(files.iter().map(String::as_str))))));
    let rows = memo(move || {
        tree.with(|tree| tree.0.as_ref().map_or(vec![], |tree| {
            expanded.with(|expanded| {
                visible_rows(tree, expanded)
                    .into_iter()
                    .map(|row| Row {
                        name: row.node.name.clone(),
                        path: row.node.path.clone(),
                        folder: row.node.children.is_some(),
                        level: row.level,
                        place: (row.position, row.siblings),
                    })
                    .collect()
            })
        }))
    });
    let filtering = memo(move || query.with(|query| !query.trim().is_empty()));
    let matches = memo(move || {
        let Some(files) = listed.get() else { return vec![] };
        query.with(|query| filter_paths(files.iter().map(String::as_str), query, LIMIT).into_iter().map(str::to_owned).collect::<Vec<_>>())
    });
    let active = memo(move || cursor.get().min(matches.with(Vec::len).saturating_sub(1)));
    let open = move |path: &str, keep: bool| app.panel_action(&PanelAction::OpenFile { path: path.to_owned(), keep }, None);

    let shown = memo(move || {
        if let Some(why) = error.get() {
            Shown::Words(why, Role::Alert)
        } else if listed.with(Option::is_none) {
            Shown::Words("Listing files\u{2026}".to_owned(), Role::Status)
        } else if filtering.get() && matches.with(Vec::is_empty) {
            Shown::Words(format!("No file matches \u{201c}{}\u{201d}.", query.get()), Role::Status)
        } else if filtering.get() {
            Shown::Matches
        } else if rows.with(Vec::is_empty) {
            Shown::Words("No files in this folder.".to_owned(), Role::Status)
        } else {
            Shown::Tree
        }
    });

    let field = TextField::new(query)
        .inline()
        .label("Filter files")
        .hint(move || match listed.with(|files| files.as_ref().map(|files| files.len())) {
            None => "Listing files\u{2026}".to_owned(),
            Some(count) => format!("Filter {} files", grouped(count)),
        })
        .on_change(move |_| cursor.set(0))
        .el();
    plain_hint(field);
    field.grow().role(Role::ComboBox).expanded(memo(move || shown.with(|shown| *shown == Shown::Matches))).on_key(move |event| {
        if !event.down || query.with_peek(String::is_empty) || error.with_peek(Option::is_some) {
            return false;
        }
        match event.key {
            Key::Down => cursor.set((active.peek() + 1).min(matches.with_peek(Vec::len).saturating_sub(1))),
            Key::Up => cursor.set(active.peek().saturating_sub(1)),
            Key::Enter => match matches.peek().get(active.peek()) {
                Some(path) => open(path, event.mods.ctrl || event.mods.meta),
                None => return false,
            },
            Key::Escape => query.set(String::new()),
            _ => return false,
        }
        true
    });
    let search = row().h(44.0).shrink(0.0).gap(8.0).align(Align::Center).pad_each(EDGE, 4.0, 14.0, 9.0).children([
        klein_look::icon(icons::SEARCH, 14.0).color(muted),
        field,
        small_icon("Refresh", icons::REFRESH_CW, 12.0).on_click(move || reload.update(|count| *count += 1)).el(),
        col().click_through().pin(Some(0.0), None, Some(0.0), Some(0.0)).h(1.0).bg(|| tokens().hairline),
    ]);

    let inside = col().each(
        move || vec![shown.get()],
        Clone::clone,
        move |shown| match shown.peek() {
            Shown::Words(text, role) => col().align(Align::Start).pad(8.0, 4.0).max_w(386.26).role(role).label(text.clone()).child(empty_words(text)),
            Shown::Matches => found(matches, selected, cursor, active, open),
            Shown::Tree => tree_rows(rows, expanded, selected, open),
        },
    );
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).fill().child(inside.pad_each(12.0, 8.0, 12.0, 16.0));
    // With no rows that would be the list, this is what the words in it are about.
    let wordy = memo(move || shown.with(|shown| matches!(shown, Shown::Words(..))));
    effect(move || {
        let name = wordy.get().then(|| if filtering.get() { "Matching files" } else { "Files" }.to_owned());
        view.semantics(|s| (s.role, s.label) = (if name.is_some() { Role::Group } else { Role::ScrollArea }, name));
    });
    let note = memo(move || cut.get() && !filtering.get());
    col().grow().min_h(0.0).children([search, col().grow().min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)])]).child_if(note, move || {
        let count = listed.with_peek(|files| files.as_ref().map_or(0, |files| files.len()));
        files_note(format!("Only the first {} files are listed.", grouped(count))).role(Role::Status)
    })
}

/// A tree is as good as another only when it is the same one.
#[derive(Clone)]
struct Whole(Option<Rc<TreeNode>>);
impl PartialEq for Whole {
    fn eq(&self, other: &Self) -> bool {
        match (&self.0, &other.0) {
            (Some(own), Some(other)) => Rc::ptr_eq(own, other),
            (None, None) => true,
            _ => false,
        }
    }
}

#[derive(Clone, PartialEq, Eq, Hash)]
enum Shown {
    Words(String, Role),
    Matches,
    Tree,
}

/// A line under the list about what it leaves out.
pub fn files_note(text: String) -> El {
    row().shrink(0.0).pad(EDGE, 8.0).label(text.clone()).child(words(text, Type::META).color(muted))
}

fn row_ground(feel: klein_kit::Feel, lit: impl Fn() -> bool + 'static, selected: impl Fn() -> bool + 'static) -> impl Fn() -> Color + 'static {
    move || {
        if selected() {
            tokens().selected
        } else if lit() || feel.hover() {
            tokens().hover
        } else {
            Color::CLEAR
        }
    }
}

fn found(
    matches: Signal<Vec<String>>,
    selected: Signal<Option<String>>,
    cursor: Signal<usize>,
    active: Signal<usize>,
    open: impl Fn(&str, bool) + Copy + 'static,
) -> El {
    let last = Rc::new(Cell::new(None));
    col().role(Role::List).label("Matching files").each(
        move || matches.get().into_iter().enumerate().collect::<Vec<_>>(),
        |(_, path)| path.clone(),
        move |item| {
            let path = item.peek().1;
            let (own, twice) = (path.clone(), path.clone());
            let (e, feel) = bare(size::ITEM_RADIUS, -2.0, move || open(&own, false));
            let lit = memo(move || item.with(|(at, _)| *at) == active.get());
            let own = path.clone();
            let is = memo(move || selected.with(|path| path.as_deref() == Some(own.as_str())));
            let folder = path.rfind('/').map_or("", |at| &path[..at]).to_owned();
            e.h(size::ITEM_HEIGHT)
                .gap(8.0)
                .pad(8.0, 0.0)
                .align(Align::Center)
                .keep_focus()
                .skip_tab()
                .role(Role::ListItem)
                .label(format!("{} {folder}", file_name(&path)).trim_end().to_owned())
                .selected(lit)
                .title(path.clone())
                .bg(row_ground(feel, move || lit.get(), move || is.get()))
                .on_double_click(move |_| open(&twice, true))
                .children([
                    klein_look::icon(glyph(&path), 14.0).color(muted),
                    row().shrink(1.0).min_w(0.0).child(words(file_name(&path).to_owned(), ROW).color(foreground).one_line()),
                    row().grow().min_w(0.0).child(words(folder, Type::new(size::TEXT_META, 20.0)).color(muted).one_line()),
                ]);
            effect(move || {
                if lit.get() {
                    e.reveal();
                }
            });
            on_real_move(e, last.clone(), move || cursor.set(item.with_peek(|(at, _)| *at)))
        },
    )
}

fn tree_rows(
    rows: Signal<Vec<Row>>,
    expanded: Signal<HashSet<String>>,
    selected: Signal<Option<String>>,
    open: impl Fn(&str, bool) + Copy + 'static,
) -> El {
    let places = Places::default();
    let toggle = move |path: &str| {
        expanded.update(|open| {
            if !open.remove(path) {
                open.insert(path.to_owned());
            }
        });
    };
    // Which row has the keyboard, or had it last.
    let at = signal(None::<String>);
    let stop = memo(move || rows.with(|rows| at.get().filter(|at| rows.iter().any(|row| row.path == *at)).or_else(|| rows.first().map(|row| row.path.clone()))));
    let own = places.clone();
    let list = col().role(Role::Tree).label("Files").each(
        move || rows.get(),
        |row| row.path.clone(),
        move |item| {
            let Row { name, path, folder, .. } = item.peek();
            let (own, twice) = (path.clone(), path.clone());
            let (e, feel) = bare(size::ITEM_RADIUS, -2.0, move || if folder { toggle(&own) } else { open(&own, false) });
            keep_place(&places, &path, e);
            let own = path.clone();
            let is = memo(move || selected.with(|path| path.as_deref() == Some(own.as_str())));
            let own = path.clone();
            let is_open = memo(move || folder && expanded.with(|open| open.contains(&own)));
            e.h(size::ITEM_HEIGHT).gap(8.0).align(Align::Center).role(Role::TreeItem).label(name.clone()).title(path.clone()).bg(row_ground(feel, || false, move || is.get()));
            effect(move || {
                let (level, place) = item.with(|row| (row.level, row.place));
                e.pad_each(8.0 + (level - 1) as f32 * 12.0, 0.0, 8.0, 0.0);
                e.semantics(|s| {
                    s.level = level as u8;
                    s.place = Some((place.0 as u32, place.1 as u32));
                });
            });
            let own = path.clone();
            e.on_focus(move |on| {
                if on {
                    at.set(Some(own.clone()));
                }
            });
            if folder {
                let turned = eased(move || if is_open.get() { 90.0 } else { 0.0 }, FAST, EASE);
                e.expanded(is_open)
                    .child(klein_look::icon(icons::CHEVRON_RIGHT, 12.0).color(muted).rotate(move || turned.get()))
                    .child(row().size(14.0, 14.0).shrink(0.0).swap(is_open, |open| klein_look::icon(if open { icons::FOLDER_OPEN } else { icons::FOLDER }, 14.0).color(muted)));
            } else {
                e.selected(is)
                    .on_double_click(move |_| open(&twice, true))
                    .children([row().w(12.0).shrink(0.0), klein_look::icon(glyph(&path), 14.0).color(muted)]);
            }
            let ink = if folder { secondary } else { foreground };
            e.child(row().shrink(1.0).min_w(0.0).child(words(name, ROW).color(ink).one_line()))
        },
    );
    list.on_key(move |event| {
        if !event.down || event.mods.meta || event.mods.ctrl || event.mods.alt {
            return false;
        }
        let rows = rows.peek();
        let Some(index) = stop.peek().and_then(|path| rows.iter().position(|row| row.path == path)) else { return false };
        let row = &rows[index];
        let is_open = row.folder && untrack(|| expanded.with(|open| open.contains(&row.path)));
        let mut next = index;
        match event.key {
            Key::Home => next = 0,
            Key::End => next = rows.len() - 1,
            Key::Down => next += 1,
            Key::Up => next = next.saturating_sub(1),
            Key::Right if is_open => next += 1,
            Key::Right if row.folder => toggle(&row.path),
            Key::Left if is_open => toggle(&row.path),
            Key::Left if row.level > 1 => {
                while next > 0 && rows[next].level >= row.level {
                    next -= 1;
                }
            }
            Key::Left | Key::Right => {}
            _ => return false,
        }
        if next != index
            && let Some(row) = rows.get(next).and_then(|row| place_of(&own, &row.path))
        {
            row.focus();
            row.reveal();
        }
        true
    })
}
