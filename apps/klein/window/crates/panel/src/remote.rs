//! The folder and the worktree of a chat that runs on another computer.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use hayai::*;
use klein_app::App;
use klein_kit::{Bar, Button, ConfirmDialog, Kind, Size, Tip, facts, item_button, beside_bars, scrollbar, spinner};
use klein_look::icons;
use klein_look::{Type, size, tokens, words};
use klein_model::document_links::is_elsewhere;
use klein_model::machine_status::bytes;
use klein_model::time;
use klein_prose::{MAX_ROWS, diff_stat};
use klein_wire::{
    BrowseLocation, ConnectionInfoKind, FileDiff, MachineApplyParams, MachineDiscardParams, MachineFileResult, MachineFilesResult, MachineReviewParams,
    MachineReviewResult, MachineSnapshot, WorkspaceLink,
};

use crate::parts::*;
use crate::review::{file_in, more_in};

/// `.mc-content`: 13.5 and 12.5 with half a line more.
const TEXT: Type = Type::new(size::TEXT_UI, size::TEXT_UI * 1.5).body();
const NOTE: Type = Type::new(size::TEXT_META, size::TEXT_META * 1.5).body();
const LOG: Type = Type::new(size::TEXT_CODE, size::TEXT_CODE * 1.6).mono();

fn selectable_words<M>(text: impl Prop<String, M>, ty: Type, ink: fn() -> Color) -> El {
    row().selectable().role(Role::Paragraph).child(words(text, ty).color(ink).shrink(1.0))
}

fn join(path: &str, name: &str) -> String {
    if path.is_empty() { name.to_owned() } else { format!("{path}/{name}") }
}

// ---- its folder ----

/// Browses the folder of a chat on another computer, reads a file of it, and saves a copy here.
pub fn remote_files(app: App, chat_id: String) -> El {
    let (path, file) = (signal(String::new()), signal(String::new()));
    let error = signal(None::<String>);
    let (tick, cursor) = (signal(0_u32), signal(0_usize));
    let list = signal(None::<Rc<MachineFilesResult>>);
    let preview = signal(None::<Rc<MachineFileResult>>);
    let here = here();
    // A file that a link in the chat names is what it starts with, and each new one shows.
    let mine = chat_id.clone();
    effect(move || {
        let Some(asked) = app.remote_file.get().filter(|asked| asked.chat_id == mine) else { return };
        let above = if is_elsewhere(&asked.path) { String::new() } else { asked.path.rsplit_once('/').map_or(String::new(), |(above, _)| above.to_owned()) };
        file.set(asked.path);
        path.set(above);
        app.remote_file.set(None);
    });
    let turn = Rc::new(Cell::new(0_u64));
    // The row a closed file or folder was opened from gets the keyboard back.
    let returning = Rc::new(RefCell::new(None::<String>));
    let rows = Rc::new(RefCell::new(Vec::<El>::new()));

    // Where a file's folder is only matters once the file is closed.
    let wanted = memo(move || file.with(|file| if file.is_empty() { (path.get(), String::new()) } else { (String::new(), file.clone()) }));
    let (chat, alive) = (chat_id.clone(), here.clone());
    effect(move || {
        app.side_version();
        tick.get();
        let (folder, open) = wanted.get();
        let now = turn.get() + 1;
        turn.set(now);
        let (chat, alive, turn) = (chat.clone(), alive.clone(), turn.clone());
        untrack(move || {
            error.set(None);
            list.set(None);
            preview.set(None);
            let current = move || alive.get() && turn.get() == now;
            // The other computer gives out only what is in the chat's folder.
            if is_elsewhere(&open) {
                error.set(Some("This file is outside the chat's folder, so it can't be shown from here. Ask the agent what it says.".to_owned()));
            } else if open.is_empty() {
                app.machines_files(&BrowseLocation { chat_id: chat, path: folder }).then(move |found| {
                    if current() {
                        match found {
                            Ok(found) => list.set(Some(Rc::new(found))),
                            Err(why) => error.set(Some(why)),
                        }
                    }
                });
            } else {
                app.machines_file(&BrowseLocation { chat_id: chat, path: open }).then(move |read| {
                    if current() {
                        match read {
                            Ok(read) => preview.set(Some(Rc::new(read))),
                            Err(why) => error.set(Some(why)),
                        }
                    }
                });
            }
        });
    });

    let refresh = icon_button("Refresh files", icons::REFRESH_CW, 14.0).on_click(move || tick.update(|tick| *tick += 1)).el();
    let came_from = returning.clone();
    let go_up = move || {
        let (open, folder) = (file.peek(), path.peek());
        let from = if open.is_empty() { &folder } else { &open };
        *came_from.borrow_mut() = from.rsplit('/').next().map(str::to_owned);
        if open.is_empty() {
            path.set(folder.rsplit_once('/').map_or(String::new(), |(above, _)| above.to_owned()));
        } else {
            file.set(String::new());
        }
        refresh.focus();
    };
    let at_top = memo(move || file.with(String::is_empty) && path.with(String::is_empty));
    let up = icon_button(move || if file.with(String::is_empty) { "Go up a folder".to_owned() } else { "Close file preview".to_owned() }, icons::ARROW_UP, 14.0)
        .disabled(at_top)
        .on_click(go_up)
        .el();
    let place = memo(move || if file.with(|file| is_elsewhere(file)) { file.get() } else { format!("/{}", if file.with(String::is_empty) { path.get() } else { file.get() }) });
    let head = row().align(Align::Center).gap(10.0).pad(EDGE, 0.0).children([
        up,
        row().grow().min_w(0.0).role(Role::Status).label(place).live(Say::Polite).child(words(place, TEXT).color(foreground).shrink(1.0)),
        refresh,
    ]);

    /// What is under the path, each with the gap of 16 over it.
    #[derive(Clone, PartialEq, Eq, Hash)]
    enum Shown {
        Error(String),
        Waiting(bool),
        File,
        Folder,
    }
    let shown = memo(move || match error.get() {
        Some(why) => Shown::Error(why),
        None if preview.with(Option::is_some) => Shown::File,
        None if list.with(Option::is_some) => Shown::Folder,
        None => Shown::Waiting(!file.with(String::is_empty)),
    });
    let body = col().each(move || vec![shown.get()], Clone::clone, move |shown| {
        let chat = chat_id.clone();
        match shown.peek() {
            Shown::Error(why) => row().pad(EDGE, 0.0).role(Role::Alert).live(Say::Now).label(why.clone()).child(selectable_words(why, TEXT, || tokens().danger).shrink(1.0)),
            Shown::Waiting(reading) => {
                let said = if reading { "Loading file\u{2026}" } else { "Listing files\u{2026}" };
                row().pad(EDGE, 0.0).role(Role::Status).live(Say::Polite).label(said).child(words(said, TEXT).color(muted))
            }
            Shown::File => file_shown(app, chat, file.peek(), preview.peek().unwrap_or_default()),
            Shown::Folder => {
                let found = list.peek().unwrap_or_default();
                let enter = move |name: &str, folder: bool| {
                    let next = join(&path.peek(), name);
                    cursor.set(0);
                    // The row goes, so what goes back has the keyboard while the next is asked for.
                    up.focus();
                    if folder { path.set(next) } else { file.set(next) }
                };
                folder_shown(&found, &path.peek(), cursor, enter, &rows, refresh, &returning)
            }
        }
    });
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).fill().child(col().gap(16.0).pad(0.0, 16.0).children([head, body]));
    col().grow().min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)])
}

fn file_shown(app: App, chat_id: String, path: String, read: Rc<MachineFileResult>) -> El {
    // A download belongs to this preview. A new link or a refresh retires its replies.
    let here = here();
    let (saved, error) = (signal(None::<String>), signal(None::<String>));
    let about = format!("{}{}", bytes(read.size), if read.truncated { " \u{b7} partial preview" } else { "" });
    let name = path.clone();
    let save = Button::new("Save as\u{2026}").size(Size::Sm).icon(icons::DOWNLOAD, 14.0).on_click(move || {
        let here = here.clone();
        saved.set(None);
        error.set(None);
        app.machines_download(&BrowseLocation { chat_id: chat_id.clone(), path: path.clone() }).then(move |done| {
            if here.get() {
                match done {
                    Ok(Some(to)) => saved.set(Some(format!("Saved {to}"))),
                    Ok(None) => {}
                    Err(why) => error.set(Some(why)),
                }
            }
        });
    });
    let text = read.text.clone().unwrap_or_else(|| "Binary file".to_owned());
    col().pad(EDGE, 0.0).gap(16.0).each(move || error.get().into_iter().collect::<Vec<_>>(), Clone::clone, |why| {
        let why = why.peek();
        row().role(Role::Alert).live(Say::Now).label(why.clone()).child(selectable_words(why, TEXT, || tokens().danger).shrink(1.0))
    }).children([
        row().align(Align::Center).gap(10.0).children([row().grow().min_w(0.0).selectable().role(Role::Paragraph).child(facts(about, NOTE, muted)), save.el()]),
        col().each(move || saved.get().into_iter().collect::<Vec<_>>(), Clone::clone, |saved| {
            let saved = saved.peek();
            row().pad_each(0.0, 0.0, 0.0, 16.0).role(Role::Status).live(Say::Polite).label(saved.clone()).child(selectable_words(saved, NOTE, muted).shrink(1.0))
        }).child(
            col().radius(size::CONTROL_RADIUS).bg(|| tokens().well).pad(12.0, 12.0).focusable().role(Role::ScrollArea).label(name)
                .child(selectable_words(text, LOG, foreground)),
        ),
    ])
}

fn folder_shown(
    found: &Rc<MachineFilesResult>,
    path: &str,
    cursor: Signal<usize>,
    enter: impl Fn(&str, bool) + Clone + 'static,
    rows: &Rc<RefCell<Vec<El>>>,
    refresh: El,
    returning: &RefCell<Option<String>>,
) -> El {
    let note = format!("Symbolic links and common credential files are hidden.{}", if found.truncated { " Showing the first 1,500 items." } else { "" });
    let parts = col().gap(16.0).child(row().pad(EDGE, 0.0).child(selectable_words(note, NOTE, muted).shrink(1.0)));
    let count = found.entries.len();
    if count == 0 {
        let said = "No visible files in this folder.";
        return parts.child(row().pad(EDGE, 0.0).role(Role::Status).label(said).child(words(said, TEXT).color(muted)));
    }
    let active = memo(move || cursor.get().min(count - 1));
    let made: Vec<El> = found.entries.iter().enumerate().map(|(index, entry)| {
        let (enter, name, folder) = (enter.clone(), entry.name.clone(), entry.folder);
        let on = memo(move || active.get() == index);
        let e = item_button(Kind::Row, false, move || enter(&name, folder), |_| {
            vec![
                klein_look::icon(if folder { icons::FOLDER } else { icons::FILE }, 16.0).color(muted).shrink(0.0),
                row().grow().min_w(0.0).child(words(entry.name.clone(), ROW).color(move || if on.get() { tokens().control_label } else { foreground() })),
            ]
        });
        let over = e.hovered();
        e.gap(10.0)
            .pad(8.0, 8.0)
            .bg(move || if on.get() { tokens().control_active } else if over.get() { tokens().faint } else { Color::CLEAR })
            .role(Role::ListItem)
            .label(format!("{}, {}", entry.name, if folder { "folder" } else { "file" }))
            .selected(on)
            .on_focus(move |has| if has { cursor.set(index) });
        e
    }).collect();
    *rows.borrow_mut() = made.clone();

    let back = returning.take().and_then(|name| found.entries.iter().position(|entry| entry.name == name));
    if let Some(at) = back.filter(|_| refresh.is_focused()) {
        made[at].focus();
    }
    let all = rows.clone();
    let listed = col().pad(EDGE - 8.0, 0.0).role(Role::List).label(format!("Files in /{path}")).arrow_keys(Arrows::Column).children(made).on_key(move |event| {
        if !event.down {
            return false;
        }
        let at = active.peek();
        let next = match event.key {
            Key::Up => at.checked_sub(1),
            Key::Down => Some(at + 1),
            Key::Home => Some(0),
            Key::End => Some(count - 1),
            _ => return false,
        };
        if let Some(row) = next.and_then(|next| all.borrow().get(next).copied()) {
            row.focus();
        }
        true
    });
    parts.child(listed)
}

// ---- its worktree ----

fn machine_name(data: &MachineSnapshot, id: &str) -> String {
    match data.machines.iter().map(|machine| &machine.connection).find(|connection| connection.id == id) {
        Some(connection) if connection.kind == ConnectionInfoKind::Local => "this computer".to_owned(),
        Some(connection) => connection.label.clone(),
        None => "a removed computer".to_owned(),
    }
}

/// What a chat changed in its worktree on another computer, and bringing it back to the folder that was cut from.
pub fn worktree_changes(app: App, id: String) -> El {
    let data = signal(None::<Rc<MachineSnapshot>>);
    let here = here();
    app.machines_subscribe(move |next| data.set(Some(Rc::new(next))));
    app.machines_snapshot().then(move |found| {
        if here.get() && let Ok(found) = found {
            data.set(Some(Rc::new(found)));
        }
    });
    let link = memo(move || data.with(|data| data.as_ref().and_then(|data| data.workspaces.iter().find(|link| link.id == id).cloned())));
    let state = memo(move || (data.with(Option::is_some), link.with(Option::is_some)));
    col().grow().min_h(0.0).each(move || vec![state.get()], |state| *state, move |state| match state.peek() {
        (false, _) => empty("Loading\u{2026}").role(Role::Status).label("Loading\u{2026}"),
        (true, false) => empty("Klein no longer has this worktree."),
        _ => {
            let last = link.peek().unwrap_or_default();
            let computer = memo({
                let connection = last.connection_id.clone();
                move || data.with(|data| data.as_ref().map_or(String::new(), |data| machine_name(data, &connection)))
            });
            let body = changes(app, memo(move || link.get().unwrap_or_else(|| last.clone())), computer, None, Site::Panel);
            let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).fill().child(body);
            col().grow().min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)])
        }
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Doing {
    Apply,
    Undo,
    Remove,
}

/// The same in a dialog, for any worktree Klein keeps on a computer. `discarded` is for one that can be thrown away: it is not
/// the one a chat works in.
pub fn link_changes(app: App, link: Signal<WorkspaceLink>, computer: Signal<String>, discarded: Option<Rc<dyn Fn()>>) -> El {
    changes(app, link, computer, discarded, Site::Dialog)
}

fn changes(app: App, link: Signal<WorkspaceLink>, computer: Signal<String>, discarded: Option<Rc<dyn Fn()>>, at: Site) -> El {
    let (busy, comparing, tick) = (signal(None::<Doing>), signal(true), signal(0_u32));
    let found = signal(None::<Rc<MachineReviewResult>>);
    let (error, note) = (signal(None::<String>), signal(None::<(String, bool)>));
    let here = here();
    // Undo must not race a comparison with the files as they were before.
    let blocked = memo(move || busy.with(Option::is_some) || comparing.get());
    let (alive, turn) = (here.clone(), Rc::new(Cell::new(0_u64)));
    let id = memo(move || link.with(|link| link.id.clone()));
    effect(move || {
        app.side_version();
        tick.get();
        let id = id.get();
        let now = turn.get() + 1;
        turn.set(now);
        let (alive, turn) = (alive.clone(), turn.clone());
        untrack(move || {
            comparing.set(true);
            app.machines_review(&MachineReviewParams { id }).then(move |next| {
                if !alive.get() || turn.get() != now {
                    return;
                }
                match next {
                    Ok(next) => {
                        found.set(Some(Rc::new(next)));
                        error.set(None);
                    }
                    Err(why) => {
                        found.set(None);
                        error.set(Some(why));
                    }
                }
                comparing.set(false);
            });
        });
    });
    let compare = move || tick.update(|tick| *tick += 1);
    let alive = here.clone();
    let apply = Rc::new(move |from: String, to: String, undo: bool| {
        if busy.peek().is_some() {
            return;
        }
        busy.set(Some(if undo { Doing::Undo } else { Doing::Apply }));
        note.set(None);
        let (alive, origin) = (alive.clone(), link.with_peek(|link| link.origin_cwd.clone()));
        app.machines_apply(&MachineApplyParams { id: id.peek(), from, to, undo: Some(undo) }).then(move |done| {
            if !alive.get() {
                return;
            }
            note.set(Some(match done {
                Ok(done) if !done.conflicts.is_empty() => (format!("Local changes overlap in {}", done.conflicts.join(", ")), true),
                Ok(_) => {
                    compare();
                    (if undo { "Undone.".to_owned() } else { format!("Applied to {origin}.") }, false)
                }
                Err(why) => (why, true),
            }));
            busy.set(None);
        });
    });

    let head = at.pad(row().shrink(0.0).min_h(36.0).gap(10.0).align(Align::Center), EDGE, 4.0, 14.0, 0.0);
    head.child(klein_look::icon(icons::GIT_BRANCH, 14.0).color(muted).shrink(0.0))
        .child(row().shrink(1.0).min_w(0.0).child(words(move || link.with(|link| link.workspace.branch.clone()), ROW.body().weight(size::MEDIUM)).color(foreground).one_line()))
        .child(row().grow())
        .child_if(blocked, || spinner(12.0).color(muted))
        .child(icon_button("Refresh", icons::REFRESH_CW, 14.0).disabled(blocked).on_click(compare).el());

    let on_computer = move || {
        let saved = link.with(|link| link.checkpoint.as_ref().map(|checkpoint| checkpoint.saved_at));
        format!("Worktree on {}{}", computer.get(), saved.map_or(String::new(), |at| format!(", as of {}", time::date_and_clock(&time::local(at)))))
    };
    let has_undo = memo(move || link.with(|link| link.undo.is_some()));
    let some = memo(move || found.with(|found| found.as_ref().is_some_and(|found| !found.rows.is_empty())));
    let applying = memo(move || busy.get() == Some(Doing::Apply));
    let shut = memo(move || blocked.get() || found.with(|found| found.as_ref().is_none_or(|found| !found.conflicts.is_empty())));
    let origin = move || link.with(|link| link.origin_cwd.clone());
    let (undoer, applier) = (apply.clone(), apply);
    let place = at.pad(row().wrap().gap(12.0).align(Align::Center).justify(Justify::Between).shrink(0.0), EDGE, 4.0, EDGE, 8.0);
    place
        .child(row().shrink(1.0).child(words(on_computer, SMALL).color(muted).shrink(1.0)).title(move || format!("From {}", origin())))
        .child_if(has_undo, move || {
            let undoer = undoer.clone();
            Button::new("Undo")
                .icon(icons::UNDO2, 12.0)
                .tip(move || format!("Take the applied changes back out of {}", origin()))
                .disabled(blocked)
                .on_click(move || if let Some(undo) = link.with_peek(|link| link.undo.clone()) { undoer(undo.from, undo.to, true) })
                .el()
        })
        .child_if(some, move || {
            let applier = applier.clone();
            Button::new("Apply here")
                .lead(move |ink| busy_icon(applying, icons::GIT_MERGE, ink))
                .tip(move || format!("To {}", origin()))
                .disabled(shut)
                .on_click(move || if let Some(found) = found.peek() { applier(found.from.clone(), found.to.clone(), false) })
                .el()
        });

    let errors = move || {
        let held = link.with(|link| link.checkpoint_error.clone()).map(|why| format!("Couldn\u{2019}t bring over the latest changes: {why}"));
        let both = found.with(|found| {
            found.as_ref().filter(|found| !found.conflicts.is_empty()).map(|found| {
                let them = if found.conflicts.len() == 1 { "it" } else { "them" };
                format!("{} changed in both places. Resolve {them} before applying.", found.conflicts.join(", "))
            })
        });
        [error.get(), held, both].into_iter().flatten().filter(|text| !text.is_empty()).collect::<Vec<_>>()
    };
    let errors = col().shrink(0.0).each(errors, Clone::clone, move |text| said_in(at, &text.peek(), Role::Alert, || tokens().rose, None));
    let notes = col().shrink(0.0).each(move || note.get().into_iter().collect::<Vec<_>>(), Clone::clone, move |said| match said.peek() {
        (text, true) => error_in(at, &text, move || note.set(None)),
        (text, false) => said_in(at, &text, Role::Status, || tokens().green, None),
    });

    let sum = move |f: fn(&FileDiff) -> f64| move || found.with(|found| found.as_ref().map_or(0.0, |found| found.rows.iter().map(f).sum::<f64>()) as u32);
    let said = move || found.with(|found| match found.as_ref().map(|found| found.rows.len()) {
        None => if comparing.get() { "Comparing files\u{2026}".to_owned() } else { String::new() },
        Some(0) => "No changes".to_owned(),
        Some(1) => "1 changed file".to_owned(),
        Some(count) => format!("{count} changed files"),
    });
    let summary = at.pad(row().wrap().shrink(0.0).gap_xy(12.0, 0.0).min_h(32.0).align(Align::Center), EDGE, 4.0, EDGE, 4.0).children([
        words(said, SMALL).color(muted).one_line().role(Role::Status).live(Say::Polite),
        diff_stat(sum(|file| file.additions), sum(|file| file.deletions)),
        row().grow(),
    ]);
    if let Some(gone) = discarded {
        let alive = here;
        summary.child(quiet_button("Remove worktree\u{2026}", || tokens().danger, blocked, move || {
            let (alive, gone) = (alive.clone(), gone.clone());
            let cwd = link.with_peek(|link| link.workspace.cwd.clone());
            let body = format!("Deletes the files and any changes you didn\u{2019}t apply in {cwd}. The original folder is untouched.");
            ConfirmDialog::new("Remove this worktree?", body, "Remove", move || {
                if !alive.get() || busy.peek().is_some() {
                    return;
                }
                busy.set(Some(Doing::Remove));
                note.set(None);
                let (alive, gone) = (alive.clone(), gone.clone());
                app.machines_discard(&MachineDiscardParams { id: id.peek(), ..Default::default() }).then(move |done| {
                    if !alive.get() {
                        return;
                    }
                    busy.set(None);
                    match done {
                        Ok(()) => gone(),
                        Err(why) => note.set(Some((why, true))),
                    }
                });
            })
            .danger()
            .on_close(counted(app))
            .open();
        }));
    }
    let shown = move || found.with(|found| found.as_ref().map_or(vec![], |found| found.rows.iter().take(MAX_ROWS).cloned().collect::<Vec<_>>()));
    let more = memo(move || found.with(|found| found.as_ref().map_or(0, |found| found.rows.len().saturating_sub(MAX_ROWS))));
    let files = move || {
        col().shrink(0.0).pad(0.0, 4.0)
            .child(col().each(shown, |file| file.path.clone(), move |file| file_in(at, file, None, None)))
            .child_if(memo(move || more.get() > 0), move || more_in(at, move || format!("{} more not listed. Applying includes them.", more.get())))
    };
    let commits = memo(move || found.with(|found| found.as_ref().and_then(|found| found.commits.clone()).unwrap_or_default()));
    col().pad_each(0.0, 0.0, 0.0, 20.0).children([head, place, errors, notes, summary]).child_if(some, files).child_if(
        memo(move || !commits.with(Vec::is_empty)),
        move || more_in(at, move || commits.with(|commits| commits.join("\n"))),
    )
}
