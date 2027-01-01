//! The Changes tab: what is changed in the folder of the chat, staging and discarding it, committing, pushing, and opening a
//! pull request.

use std::cell::Cell;
use std::collections::HashMap;
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_app::App;
use klein_kit::{Act, Bar, Button, ConfirmDialog, Size, TextField, Tick, Tip, Variant, checkbox, beside_bars, scrollbar, spinner, underlined};
use klein_look::icons;
use klein_look::motion::{BASE, EASE, FAST, eased};
use klein_look::{Type, size, tokens, words};
use klein_model::time::now;
use klein_prose::{DiffLook, FileStatus, MAX_ROWS, diff_in, diff_stat};
use klein_wire::{DirTarget, FileDiff, FileDiffStatus, GitFile, GitStatus, MergePreview, WorktreeInfo};

use crate::merge::{MergeActions, merge_card};
use crate::parts::*;

/// The window getting the keyboard this soon after the last time doesn't have everything read again.
const FOCUS_REFRESH_GAP: f64 = 2_000.0;
/// How long a plain success notice ("Committed.") stays up.
const NOTICE: Duration = Duration::from_millis(6_000);

/// Both halves of a rename, so that staging or discarding it never splits it in two.
fn paths_of(file: &FileDiff) -> Vec<String> {
    [Some(&file.path), file.old_path.as_ref()].into_iter().flatten().cloned().collect()
}

/// Rows for files git status lists, when their diff couldn't be read.
fn rows_from_status(status: &GitStatus) -> Vec<FileDiff> {
    let row = |file: &GitFile| FileDiff {
        path: file.path.clone(),
        old_path: file.old_path.clone(),
        status: if file.old_path.is_some() || file.code.contains('R') {
            FileDiffStatus::Renamed
        } else if file.untracked || file.code.contains('A') {
            FileDiffStatus::Added
        } else if file.code.contains('D') {
            FileDiffStatus::Deleted
        } else {
            FileDiffStatus::Modified
        },
        truncated: Some(true),
        ..FileDiff::default()
    };
    status.files.iter().map(row).collect()
}

/// The folder most of the files sit in, when one holds most of them: node_modules, say.
fn bulk_folder(files: &[FileDiff]) -> Option<String> {
    let mut counts: Vec<(&str, usize)> = vec![];
    for file in files {
        let Some((top, _)) = file.path.split_once('/') else { continue };
        match counts.iter_mut().find(|(folder, _)| *folder == top) {
            Some((_, count)) => *count += 1,
            None => counts.push((top, 1)),
        }
    }
    let most = counts.iter().map(|(_, count)| *count).max()?;
    let (folder, _) = counts.iter().find(|(_, count)| *count == most)?;
    (most * 2 > files.len()).then(|| (*folder).to_owned())
}

/// A discard of `changed` edited files and `fresh` new ones, in words.
fn discard_body(changed: usize, fresh: usize) -> String {
    let back = match changed {
        1 => "1 changed file goes back to its last committed version".to_owned(),
        _ => format!("{changed} changed files go back to their last committed version"),
    };
    let gone = if fresh == 1 { "1 new file is deleted".to_owned() } else { format!("{fresh} new files are deleted") };
    let all = match (changed, fresh) {
        (0, _) => gone,
        (_, 0) => back,
        _ => format!("{back}, and {gone}"),
    };
    format!("{all}. This can't be undone.")
}
/// The same for the rows a button was for.
fn discard_words(rows: &[FileDiff]) -> String {
    let fresh = rows.iter().filter(|row| row.status == FileDiffStatus::Added).count();
    match rows {
        [only] => match &only.old_path {
            Some(old) => format!("The rename of {old} to {0} is undone: {old} comes back and {0} goes. This can't be undone.", only.path),
            None if fresh == 1 => format!("{} is a new file, so it's deleted. This can't be undone.", only.path),
            None => format!("{} goes back to its last committed version. This can't be undone.", only.path),
        },
        _ => discard_body(rows.len() - fresh, fresh),
    }
}

/// What the branch can do now.
#[derive(Clone, PartialEq, Default)]
struct Ship {
    push: bool,
    push_title: String,
    pr: bool,
}
fn ship_of(status: &GitStatus) -> Ship {
    let on_branch = status.branch.as_deref().is_some_and(|branch| branch != "detached");
    // Only when git counted: an upstream deleted on the remote has no count, and a push makes it again.
    let up_to_date = status.upstream.is_some() && status.ahead == Some(0.0);
    // A first push needs a remote to set the upstream on.
    let no_remote = status.upstream.is_none() && status.push_remote.is_none();
    let upstream = status.upstream.as_deref().unwrap_or_default();
    let push_title = if !on_branch {
        "Check out a branch to push".to_owned()
    } else if status.has_remote == Some(false) {
        "This repository has no remote to push to".to_owned()
    } else if no_remote {
        "There are several remotes and none is named origin; set remote.pushDefault to pick one".to_owned()
    } else if up_to_date {
        format!("Nothing to push: {upstream} has every commit")
    } else if status.upstream.is_none() {
        format!("Push and set the upstream to {}", status.push_remote.as_deref().unwrap_or_default())
    } else if status.upstream_gone == Some(true) {
        format!("{upstream} was deleted on the remote; pushing creates it again")
    } else {
        format!("Push to {upstream}")
    };
    // A pull request from the default branch has nowhere to go; without the remote's word, its name decides.
    let branch = status.branch.as_deref();
    let on_default = match &status.default_branch {
        Some(default) => branch == Some(default),
        None => matches!(branch, Some("main" | "master")),
    };
    Ship { push: on_branch && !no_remote && !up_to_date, push_title, pr: status.can_create_pr && on_branch && !on_default && !no_remote }
}

/// What an action left to say: words, and maybe a link, as to a new pull request.
#[derive(Clone, PartialEq, Eq, Hash, Default)]
struct Notice {
    text: String,
    link: Option<(String, String)>,
}
fn plain(text: &str) -> Notice {
    Notice { text: text.to_owned(), link: None }
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Doing {
    Stage,
    Discard,
    Commit,
    Push,
    Merge,
    Pr,
}

#[derive(Clone)]
struct Review {
    app: App,
    target: Rc<DirTarget>,
    worktree: Option<WorktreeInfo>,
    here: Rc<Cell<bool>>,
    turn: Rc<Cell<u64>>,
    read_at: Rc<Cell<f64>>,
    status: Signal<Option<Rc<GitStatus>>>,
    preview: Signal<Option<MergePreview>>,
    files: Signal<Rc<Vec<FileDiff>>>,
    loading: Signal<bool>,
    busy: Signal<Option<Doing>>,
    error: Signal<Option<String>>,
    notice: Signal<Option<Notice>>,
    message: Signal<String>,
    pr_open: Signal<bool>,
    pr_title: Signal<String>,
    pr_body: Signal<String>,
}

impl Review {
    fn refresh(&self) -> impl Future<Output = ()> + 'static {
        let own = self.clone();
        let turn = own.turn.get() + 1;
        own.turn.set(turn);
        own.read_at.set(now());
        own.loading.set(true);
        // All of it is asked at once.
        let (app, target) = (own.app, own.target.clone());
        let (status, diff) = (app.git_status(&target), app.git_diff(&target));
        let preview = own.worktree.is_some().then(|| app.merge_preview(&target));
        async move {
            let (status, diff) = (status.await, diff.await);
            let preview = match preview {
                Some(preview) => preview.await.ok(),
                None => None,
            };
            if !own.here.get() || own.turn.get() != turn {
                return;
            }
            {
                match status {
                    Ok(status) => {
                        own.app.git_was_read(Some(status.clone()));
                        own.preview.set(preview);
                        let (files, error) = match diff {
                            _ if !status.is_repo => (vec![], None),
                            Ok(files) => (files, None),
                            // The diff failed but status didn't: the files are listed without theirs.
                            Err(why) => (rows_from_status(&status), Some(format!("Couldn't read the diff: {why}"))),
                        };
                        own.files.set(Rc::new(files));
                        own.status.set(Some(Rc::new(status)));
                        own.error.set(error);
                    }
                    Err(why) => {
                        // Nothing from before, of a folder since deleted, say, stays up beside the error.
                        own.status.set(None);
                        own.preview.set(None);
                        own.files.set(Rc::default());
                        own.error.set(Some(why));
                        own.app.git_was_read(None);
                    }
                }
                own.loading.set(false);
            }
        }
    }

    /// Does something with git. It is read again either way, so that a failure leaves nothing stale.
    fn act(&self, doing: Doing, branch: bool, work: impl Future<Output = Result<Notice, String>> + 'static) {
        if self.busy.peek().is_some() {
            return;
        }
        self.busy.set(Some(doing));
        self.error.set(None);
        self.notice.set(None);
        let own = self.clone();
        spawn(async move {
            let done = work.await;
            if !own.here.get() {
                if branch {
                    own.app.git_changed();
                }
                return;
            }
            let failed = match done {
                Ok(notice) => {
                    own.notice.set(Some(notice).filter(|notice| !notice.text.is_empty()));
                    None
                }
                Err(why) => Some(why),
            };
            own.refresh().await;
            if branch {
                own.app.git_changed();
            }
            if !own.here.get() {
                return;
            }
            if failed.is_some() {
                own.error.set(failed);
            }
            own.busy.set(None);
        });
    }

    fn stage(&self, paths: Vec<String>, stage: bool) {
        let ask = self.app.git_stage(&self.target, &paths, stage);
        self.act(Doing::Stage, false, async move { ask.await.map(|()| Notice::default()) });
    }

    /// One row reads the same from its own button and from "Discard all".
    fn discard(&self, rows: &[FileDiff]) {
        let paths: Vec<String> = rows.iter().flat_map(paths_of).collect();
        let own = self.clone();
        ConfirmDialog::new("Discard changes?", discard_words(rows), "Discard", move || {
            if own.here.get() && own.busy.peek().is_none() {
                let ask = own.app.git_discard(&own.target, &paths);
                own.act(Doing::Discard, false, async move { ask.await.map(|()| Notice::default()) });
            }
        })
        .danger()
        .on_close(counted(self.app))
        .open();
    }

    fn commit(&self) {
        if self.busy.peek().is_some() || self.message.with_peek(|message| message.trim().is_empty()) {
            return;
        }
        let all = self.status.with_peek(|status| status.as_ref().is_some_and(|status| !status.files.iter().any(|file| file.staged)));
        let (ask, message, here) = (self.app.git_commit(&self.target, &self.message.peek(), all), self.message, self.here.clone());
        self.act(Doing::Commit, true, async move {
            ask.await?;
            if here.get() {
                message.set(String::new());
            }
            Ok(plain("Committed."))
        });
    }

    fn push(&self) {
        if self.busy.peek().is_some() {
            return;
        }
        let ask = self.app.git_push(&self.target);
        self.act(Doing::Push, true, async move { Ok(plain(&format!("Pushed {}.", ask.await?))) });
    }

    fn merge(&self) {
        if self.busy.peek().is_some() {
            return;
        }
        let ask = self.app.merge_worktree(&self.target);
        self.act(Doing::Merge, true, async move { ask.await.map(|said| plain(&said)) });
    }

    fn create_pr(&self, close: impl Fn(bool) + 'static) {
        let Some(status) = self.status.peek() else { return };
        if self.busy.peek().is_some() || self.pr_title.with_peek(|title| title.trim().is_empty()) {
            return;
        }
        let (own, title, body) = (self.clone(), self.pr_title.peek(), self.pr_body.peek());
        self.act(Doing::Pr, true, async move {
            if status.upstream.is_none() || status.ahead.is_none_or(|ahead| ahead > 0.0) {
                own.app.git_push(&own.target).await?;
            }
            let pr = own.app.git_create_pr(&own.target, &title, &body).await?;
            if own.here.get() {
                close(true);
            }
            let number = pr.url.split_once("/pull/").map(|(_, rest)| rest.chars().take_while(char::is_ascii_digit).collect::<String>());
            let label = number.filter(|number| !number.is_empty()).map_or("pull request".to_owned(), |number| format!("pull request #{number}"));
            Ok(Notice { text: if pr.existed { "This branch already has an open" } else { "Opened" }.to_owned(), link: Some((pr.url, label)) })
        });
    }
}

#[derive(Clone, PartialEq, Eq, Hash)]
enum Shown {
    Loading,
    Failed,
    NoGit(bool),
    Changes,
}

pub fn review(app: App, target: DirTarget, worktree: Option<WorktreeInfo>) -> El {
    let own = Review {
        app,
        target: Rc::new(target),
        worktree,
        here: here(),
        turn: Rc::default(),
        read_at: Rc::default(),
        status: signal(None),
        preview: signal(None),
        files: signal(Rc::default()),
        loading: signal(true),
        busy: signal(None),
        error: signal(None),
        notice: signal(None),
        message: signal(String::new()),
        pr_open: signal(false),
        pr_title: signal(String::new()),
        pr_body: signal(String::new()),
    };
    let again = own.clone();
    effect(move || {
        app.side_version();
        untrack(|| spawn(again.refresh()));
    });
    let (again, was) = (own.clone(), Cell::new(app.focused.peek()));
    effect(move || {
        let focused = app.focused.get();
        if focused && !was.replace(focused) && now() - again.read_at.get() >= FOCUS_REFRESH_GAP {
            untrack(|| spawn(again.refresh()));
        }
    });
    let (notice, leaving) = (own.notice, Rc::new(std::cell::RefCell::new(None::<Timer>)));
    let stop = leaving.clone();
    effect(move || {
        let plain = notice.with(|notice| notice.as_ref().is_some_and(|notice| notice.link.is_none()));
        if let Some(before) = leaving.take() {
            before.stop();
        }
        if plain {
            *leaving.borrow_mut() = Some(after(NOTICE, move || notice.set(None)));
        }
    });
    on_cleanup(move || {
        if let Some(before) = stop.take() {
            before.stop();
        }
    });

    let (status, error) = (own.status, own.error);
    let shown = memo(move || {
        status.with(|status| match status {
            Some(status) if !status.is_repo => Shown::NoGit(status.git_missing == Some(true)),
            Some(_) => Shown::Changes,
            None if error.with(Option::is_some) => Shown::Failed,
            None => Shown::Loading,
        })
    });
    col().grow().min_h(0.0).each(
        move || vec![shown.get()],
        Clone::clone,
        move |shown| match shown.peek() {
            Shown::NoGit(true) => empty("Install Git and reopen this panel to track changes and checkpoints."),
            Shown::NoGit(false) => empty("No Git repository. See each reply for changes reported by the agent."),
            Shown::Loading => empty_box(row().align(Align::Center).gap(8.0).role(Role::Status).label("Reading changes\u{2026}").children([spinner(12.0).color(muted), empty_words("Reading changes\u{2026}")])),
            Shown::Failed => failed(&own),
            Shown::Changes => changes(&own),
        },
    )
}

fn failed(own: &Review) -> El {
    let (error, loading, again) = (own.error, own.loading, own.clone());
    let text = memo(move || error.get().unwrap_or_default());
    empty_box(col().align(Align::Start).gap(12.0).children([
        row().selectable().role(Role::Alert).label(text).child(empty_words(text)),
        Button::new("Try again").lead(move |ink| busy_icon(loading, icons::REFRESH_CW, ink)).disabled(loading).on_click(move || spawn(again.refresh())).el(),
    ]))
}

fn changes(own: &Review) -> El {
    let (app, status, files, busy) = (own.app, own.status, own.files, own.busy);
    let any_busy = memo(move || busy.with(Option::is_some));
    let now_status = move |f: fn(&GitStatus) -> Option<String>| memo(move || status.with(|status| status.as_ref().and_then(|status| f(status))));

    // ---- the branch ----
    let (branch, upstream) = (now_status(|status| status.branch.clone()), now_status(|status| status.upstream.clone()));
    let gone = memo(move || status.with(|status| status.as_ref().is_some_and(|status| status.upstream_gone == Some(true))));
    let count = move |f: fn(&GitStatus) -> Option<f64>| memo(move || status.with(|status| status.as_ref().and_then(|status| f(status)).unwrap_or(0.0) as usize));
    let (ahead, behind) = (count(|status| status.ahead), count(|status| status.behind));
    let arrow = move |icon, count: Signal<usize>| {
        move || {
            row().align(Align::Center).gap(1.0).shrink(0.0).children([
                klein_look::icon(icon, 12.0).color(muted),
                words(move || count.get().to_string(), SMALL.tabular()).color(muted).one_line(),
            ])
        }
    };
    let (loading, again, editor) = (own.loading, own.clone(), own.clone());
    let head = row().shrink(0.0).min_h(36.0).gap(10.0).align(Align::Center).pad_each(EDGE, 4.0, 14.0, 0.0);
    head.child(klein_look::icon(icons::GIT_BRANCH, 14.0).color(muted).shrink(0.0))
        .child(row().shrink(1.0).min_w(0.0).child(words(move || branch.get().unwrap_or("\u{2026}".to_owned()), ROW.body().weight(size::MEDIUM)).color(foreground).one_line()))
        .child_if(memo(move || upstream.with(Option::is_some)), move || {
            row().shrink(0.0).gap(8.0).child_if(memo(move || ahead.get() > 0), arrow(icons::ARROW_UP, ahead)).child_if(memo(move || behind.get() > 0), arrow(icons::ARROW_DOWN, behind)).title(move || {
                let upstream = upstream.get().unwrap_or_default();
                if gone.get() { format!("Tracking {upstream}, which was deleted on the remote") } else { format!("Tracking {upstream}") }
            })
        })
        .child(row().grow())
        .child_if(memo(move || loading.get() || any_busy.get()), || spinner(12.0).color(muted))
        .child(row().gap(4.0).shrink(0.0).children([
            icon_button("Refresh", icons::REFRESH_CW, 14.0).on_click(move || spawn(again.refresh())).el(),
            icon_button("Open in editor", icons::EXTERNAL_LINK, 14.0)
                .on_click(move || {
                    let (here, error) = (editor.here.clone(), editor.error);
                    app.open_in_editor(&editor.target, None).then(move |opened| {
                        if here.get() && let Err(why) = opened {
                            error.set(Some(why));
                        }
                    });
                })
                .el(),
        ]));

    // ---- what it says ----
    let (error, notice) = (own.error, own.notice);
    let errors = col().each(move || error.get().into_iter().collect::<Vec<_>>(), Clone::clone, move |text| error_row(&text.peek(), move || error.set(None)));
    let notices = col().each(move || notice.get().into_iter().collect::<Vec<_>>(), Clone::clone, |notice| notice_row(&notice.peek()));

    // ---- what is changed ----
    let staged = memo(move || status.with(|status| {
        // A path can be listed twice, as a staged deletion and an untracked file after `git rm --cached`; its row is
        // staged or unstaged if either is.
        let mut by_path = HashMap::<String, (bool, bool)>::new();
        for file in status.iter().flat_map(|status| &status.files) {
            let seen = by_path.entry(file.path.clone()).or_default();
            *seen = (seen.0 || file.staged, seen.1 || file.unstaged);
        }
        by_path
    }));
    let whole = move |path: &str| staged.with(|staged| staged.get(path).is_some_and(|(staged, unstaged)| *staged && !unstaged));
    // A row counts as staged only when all of it is: a partly staged set still offers "Stage all".
    let all_staged = memo(move || files.with(|files| !files.is_empty() && files.iter().all(|file| whole(&file.path))));
    let total = memo(move || files.with(|files| files.len()));
    let sum = move |f: fn(&FileDiff) -> f64| move || files.with(|files| files.iter().map(f).sum::<f64>() as u32);
    let some = memo(move || total.get() > 0);
    let summary = row().wrap().shrink(0.0).gap_xy(12.0, 0.0).min_h(32.0).align(Align::Center).pad(EDGE, 4.0);
    let said = move || match total.get() {
        0 => "No changes".to_owned(),
        1 => "1 changed file".to_owned(),
        count => format!("{count} changed files"),
    };
    let spacer = row().grow();
    let room = summary.measured();
    // In a panel too narrow for one line it fills a line of its own, so that both actions drop together.
    effect(move || _ = spacer.min_w(if room.get().0 > 0.0 && room.get().0 - 2.0 * EDGE < 336.0 { Len::Part(1.0) } else { Len::Px(0.0) }));
    let (stager, discarder) = (own.clone(), own.clone());
    summary.children([words(said, SMALL).color(muted).one_line().role(Role::Status), diff_stat(sum(|file| file.additions), sum(|file| file.deletions)), spacer]).child_if(some, move || {
        let (stager, discarder) = (stager.clone(), discarder.clone());
        row().shrink(0.0).gap(12.0).children([
            quiet_button(move || if all_staged.get() { "Unstage all".to_owned() } else { "Stage all".to_owned() }, foreground, any_busy, move || {
                stager.stage(files.peek().iter().flat_map(paths_of).collect(), !all_staged.peek());
            }),
            quiet_button("Discard all", || tokens().danger, any_busy, move || discarder.discard(&files.peek())),
        ])
    });
    let listed = own.clone();
    let list = move || {
        let own = listed.clone();
        let shown = move || files.with(|files| files.iter().take(MAX_ROWS).cloned().collect::<Vec<_>>());
        col().shrink(0.0).pad(0.0, 4.0)
            .child(col().role(Role::Group).label("Changed files").each(shown, |file| file.path.clone(), move |file| changed_row(&own, file, staged, any_busy)))
            .child_if(memo(move || total.get() > MAX_ROWS), move || {
                let text = move || files.with(|files| {
                    let more = files.len().saturating_sub(MAX_ROWS);
                    let where_ = bulk_folder(files).map_or(".".to_owned(), |folder| format!(", mostly in {folder}/. Should it be in .gitignore?"));
                    format!("{more} more {} not listed{where_}", if more == 1 { "file" } else { "files" })
                });
                more_row(text)
            })
    };

    // ---- sending it on ----
    let ship = memo(move || status.with(|status| status.as_deref().map(ship_of).unwrap_or_default()));
    let can_pr = memo(move || ship.with(|ship| ship.pr));
    let toggle = Rc::new(Cell::new(None::<El>));
    let (own_ship, own_toggle) = (own.clone(), toggle.clone());
    // Push and Create PR: in the row under the message when there is something to commit, else in a row of their own.
    let shipping = move |boxed: bool| {
        let pr_open = own_ship.pr_open;
        let pushing = memo(move || busy.get() == Some(Doing::Push));
        let off = memo(move || any_busy.get() || !ship.with(|ship| ship.push));
        let title = move || ship.with(|ship| ship.push_title.clone());
        let pusher = own_ship.clone();
        let push = if boxed {
            box_button("Push", move |ink| busy_icon(pushing, icons::UPLOAD, ink), off, None, move || pusher.push())
        } else {
            Button::new("Push").lead(move |ink| busy_icon(pushing, icons::UPLOAD, ink)).disabled(off).on_click(move || pusher.push()).el()
        };
        let toggle = own_toggle.clone();
        row().gap(6.0).shrink(0.0).child(push.title(title)).child_if(can_pr, move || {
            let flip = move || pr_open.update(|open| *open = !*open);
            let lead = |ink| klein_look::icon(icons::GIT_PULL_REQUEST, 12.0).color(ink);
            let e = if boxed {
                box_button("Create PR", lead, any_busy, Some(pr_open), flip)
            } else {
                Button::new("Create PR").lead(lead).disabled(any_busy).expanded(pr_open).on_click(flip).el()
            };
            toggle.set(Some(e));
            e
        })
    };
    let committer = own.clone();
    let ending = col().shrink(0.0).swap(some, move |some| {
        if some {
            commit_box(&committer, any_busy, can_pr, shipping(true))
        } else {
            row().pad(EDGE, 8.0).child(shipping(false))
        }
    });

    let form = own.clone();
    let body = col().pad_each(0.0, 0.0, 0.0, 20.0).children([head, worktree_part(own, any_busy), errors, notices, summary])
        .child_if(some, list)
        .child(ending)
        .child_if(memo({
            let open = own.pr_open;
            move || open.get() && can_pr.get()
        }), move || pr_form(&form, any_busy, toggle.clone()));
    let view = col().scroll().scrollbars(Bars::Never).focus_ring(false).fill().child(body);
    col().grow().min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)])
}

pub fn more_row(text: impl Fn() -> String + 'static) -> El {
    more_in(Site::Panel, text)
}
pub fn more_in(place: Site, text: impl Fn() -> String + 'static) -> El {
    place.pad(row().shrink(0.0), EDGE, 8.0, EDGE, 8.0).child(words(text, Type::META).color(muted))
}

fn notice_row(notice: &Notice) -> El {
    let Notice { text, link } = notice.clone();
    let Some((url, label)) = link else { return said_row(&text, Role::Status, || tokens().green, None) };
    let e = row().shrink(0.0).wrap().pad_each(EDGE, 8.0, 14.0, 8.0).role(Role::Status).live(Say::Polite).label(format!("{text} {label}"));
    let (link, _) = bare(size::RADIUS_SM, 1.0, {
        let url = url.clone();
        move || request(Request::OpenUrl(url.clone()))
    });
    let ink = eased_color(foreground);
    link.role(Role::Link).label(label.clone()).title(url).cursor(Cursor::Hand).child(underlined(label, Type::META, ink, 2.0, || true));
    e.children([words(format!("{text}\u{a0}"), Type::META).color(|| tokens().green), link])
}

/// The branch of a worktree against the one it was cut from.
fn worktree_part(own: &Review, any_busy: Signal<bool>) -> El {
    let Some(worktree) = own.worktree.clone().filter(|_| own.target.chat_id.is_some()) else { return col() };
    let (app, preview, loading, busy) = (own.app, own.preview, own.loading, own.busy);
    let merging = memo(move || busy.get() == Some(Doing::Merge));
    // 0: the graph, 1: it is being read, 2: git couldn't say.
    let state = memo(move || if preview.with(Option::is_some) { 0 } else if loading.get() { 1 } else { 2 });
    let own = own.clone();
    col().shrink(0.0).each(move || vec![state.get()], |state| *state, move |state| {
        let merger = own.clone();
        let merge: Act = Rc::new(move || merger.merge());
        match state.peek() {
            0 => {
                let last = preview.peek().unwrap_or_default();
                let shown = memo(move || preview.get().unwrap_or_else(|| last.clone()));
                merge_card(app, shown, merging, MergeActions { merge: Some(merge), can_ask: true, compact: false })
            }
            1 => row().pad_each(EDGE, 4.0, EDGE, 12.0).child(row().min_h(22.0).align(Align::Center).gap(8.0).children([
                spinner(12.0).color(foreground),
                words("Reading the branch\u{2026}", Type::META).color(foreground),
            ])),
            _ => {
                let WorktreeInfo { branch, base, .. } = worktree.clone();
                let text = rich({
                    let (branch, base) = (branch.clone(), base.clone());
                    move || {
                        let strong = foreground();
                        Rich::new().text("Worktree on ").colored(&branch, strong).text(", cut from ").colored(&base, strong)
                    }
                });
                text.text_as(|| SMALL.style(muted()));
                row().wrap().gap(12.0).align(Align::Center).justify(Justify::Between).pad_each(EDGE, 4.0, EDGE, 8.0).children([
                    text.shrink(1.0),
                    Button::new(format!("Merge into {base}"))
                        .lead(move |ink| busy_icon(merging, icons::GIT_MERGE, ink))
                        .tip(format!("Merge {branch} into {base} in the project folder"))
                        .disabled(any_busy)
                        .on_click(move || merge())
                        .el(),
                ])
            }
        }
    })
}

/// The box a message is written in, which has its actions inside.
fn message_box(content: impl IntoIterator<Item = El>, inside: impl Fn() -> bool + 'static) -> El {
    let e = col().radius(size::CARD_RADIUS).bg(|| tokens().card).pad(1.0, 1.0).clip();
    let edge = eased(move || if inside() { tokens().exact.foreground.mix(0.24, tokens().exact.shade).into() } else { tokens().border }, FAST, EASE);
    e.children(content).border(1.0, edge);
    col().shrink(0.0).pad_each(EDGE, 12.0, EDGE, 0.0).child(e)
}
/// A field in such a box, as high as what is in it, up to two fifths of the window.
fn boxed(field: El, top: f32, least: f32) -> El {
    let window = window_size(this_window());
    effect(move || _ = field.max_h((window.get().1 * 0.4).max(least)));
    field.pad_each(14.0, top, 14.0, 4.0).min_h(least)
}

fn commit_box(own: &Review, any_busy: Signal<bool>, can_pr: Signal<bool>, shipping: El) -> El {
    let (status, message, busy) = (own.status, own.message, own.busy);
    let staged = memo(move || status.with(|status| status.as_ref().map_or(0, |status| status.files.iter().filter(|file| file.staged).count())));
    let all = memo(move || staged.get() == 0);
    let field = TextField::area(message, 1)
        .inline()
        .label(move || if all.get() { "Commit message for all changes".to_owned() } else { "Commit message for staged changes".to_owned() })
        .hint(move || match staged.get() {
            0 => "Commit message (commits all changes)".to_owned(),
            1 => "Commit message (commits 1 staged file)".to_owned(),
            count => format!("Commit message (commits {count} staged files)"),
        })
        .el();
    let sender = own.clone();
    boxed(field, 12.0, 72.0).on_key(move |event| {
        let send = event.down && event.key == Key::Enter && (event.mods.ctrl || event.mods.meta);
        if send {
            sender.commit();
        }
        send
    });
    let committing = memo(move || busy.get() == Some(Doing::Commit));
    let off = memo(move || any_busy.get() || message.with(|message| message.trim().is_empty()));
    let sender = own.clone();
    let commit = Button::new(move || if all.get() { "Commit all".to_owned() } else { "Commit staged".to_owned() })
        .size(Size::Sm)
        .variant(Variant::Primary)
        .lead(move |ink| busy_icon(committing, icons::CHECK, ink))
        .disabled(off)
        .on_click(move || sender.commit())
        .el();
    let actions = row().wrap().gap(6.0).align(Align::Center).justify(Justify::End).pad(8.0, 8.0);
    let room = actions.measured();
    // Where all of it doesn't fit in one line, the hint goes rather than become a column of words.
    let hinted = memo(move || room.get().0 > if can_pr.get() { 430.0 } else { 324.0 });
    let hint = format!("{}Enter to commit", mod_key(own.app));
    actions.children([
        row().grow().min_w(0.0).child_if(hinted, move || row().pad_each(6.0, 0.0, 0.0, 0.0).child(words(hint.clone(), SMALL).color(muted).one_line())),
        shipping,
        commit,
    ]);
    let focused = field.focused();
    let near = actions.focused_by_key();
    message_box([field, actions], move || focused.get() || near.get())
}

fn pr_form(own: &Review, any_busy: Signal<bool>, toggle: Rc<Cell<Option<El>>>) -> El {
    let (title, body, busy, open) = (own.pr_title, own.pr_body, own.busy, own.pr_open);
    let close = move |clear: bool| {
        open.set(false);
        if clear {
            title.set(String::new());
            body.set(String::new());
        }
        // The field that has the keyboard goes with the form.
        if let Some(toggle) = toggle.get() {
            toggle.focus();
        }
    };
    let head = TextField::new(title).inline().typed(ROW.weight(size::MEDIUM).line(17.5)).label("Pull request title").hint("Pull request title").autofocus().el();
    let text = TextField::area(body, 1).inline().label("Pull request description").hint("Description").el();
    let making = memo(move || busy.get() == Some(Doing::Pr));
    let off = memo(move || any_busy.get() || title.with(|title| title.trim().is_empty()));
    let (cancel, done, escape) = (close.clone(), close.clone(), close);
    let maker = own.clone();
    let actions = row().wrap().gap(6.0).align(Align::Center).justify(Justify::End).pad(8.0, 8.0);
    let room = actions.measured();
    let note = row().grow().min_w(0.0).pad_each(6.0, 0.0, 0.0, 0.0).child(words("Pushes the branch if needed.", SMALL).color(muted).one_line());
    // It says something, so it gets a line of its own where there is no room beside the buttons.
    effect(move || _ = note.w(if room.get().0 <= 430.0 { Len::Part(1.0) } else { Len::Auto }));
    actions.children([
        note,
        box_button("Cancel", |_| col(), making, None, move || cancel(true)),
        Button::new("Create pull request")
            .size(Size::Sm)
            .variant(Variant::Primary)
            .lead(move |ink| busy_icon(making, icons::GIT_PULL_REQUEST, ink))
            .disabled(off)
            .on_click(move || maker.create_pr(done.clone()))
            .el(),
    ]);
    let (one, two, near) = (head.focused(), text.focused(), actions.focused_by_key());
    // A field of one line has its text in the middle of its box, whatever its padding is.
    let line = row().h(33.5).pad_each(14.0, 12.0, 14.0, 4.0).cursor(Cursor::Text).child(head.grow().min_w(0.0)).on_event(move |event| {
        if matches!(event, Event::Up(_)) {
            head.focus();
        }
        false
    });
    // All of it comes into view with the keyboard, not only the text.
    head.on_focus(move |on| if on { _ = line.reveal() });
    message_box([line, boxed(text, 4.0, 72.0), actions], move || one.get() || two.get() || near.get()).on_key(move |event| {
        let leave = event.down && event.key == Key::Escape && !making.peek();
        if leave {
            escape(false);
        }
        leave
    })
}

pub fn status_of(status: &FileDiffStatus) -> FileStatus {
    match status {
        FileDiffStatus::Added => FileStatus::Added,
        FileDiffStatus::Deleted => FileStatus::Deleted,
        FileDiffStatus::Renamed => FileStatus::Renamed,
        _ => FileStatus::Modified,
    }
}

fn changed_row(own: &Review, file: Signal<FileDiff>, staged: Signal<HashMap<String, (bool, bool)>>, any_busy: Signal<bool>) -> El {
    let (own, path) = (own.clone(), file.peek().path);
    let app = own.app;
    let actions = move || {
        let (stager, discarder, name) = (own.clone(), own.clone(), path.clone());
        let tick = memo(move || staged.with(|staged| match staged.get(&name) {
            Some((true, false)) => Tick::On,
            Some((true, true)) => Tick::Some,
            _ => Tick::Off,
        }));
        let name = path.clone();
        let check = checkbox(tick, any_busy, move |_| stager.stage(paths_of(&file.peek()), tick.peek() != Tick::On))
            .label(move || if tick.get() == Tick::On { format!("Unstage {name}") } else { format!("Stage {name}") })
            .title(move || match tick.get() {
                Tick::On => "Staged \u{2014} click to unstage".to_owned(),
                Tick::Some => "Partly staged \u{2014} click to stage the rest".to_owned(),
                Tick::Off => "Stage".to_owned(),
            });
        // All of its 24 pixels take the click.
        let stager = own.clone();
        let press = move || if !any_busy.peek() { stager.stage(paths_of(&file.peek()), tick.peek() != Tick::On) };
        let place = row().size(24.0, 24.0).center().shrink(0.0).on_click(press).skip_tab().focus_ring(false).child(check);
        let trash = icon_button(format!("Discard {path}"), icons::TRASH2, 12.0)
            .size(Size::Xs)
            .danger()
            .tip("Discard changes")
            .disabled(any_busy)
            .on_click(move || discarder.discard(&[file.peek()]))
            .el();
        (place, trash)
    };
    file_row(file, Some(Rc::new(actions)), Some(Rc::new(move |path| app.open_active_file(Some(path)))))
}

/// All that is written in a row.
fn row_name(file: &FileDiff) -> String {
    let count = |sign: &str, count: f64| (count > 0.0).then(|| format!("{sign}{count}"));
    let new = (file.status == FileDiffStatus::Added).then(|| "new".to_owned());
    [Some(file.path.clone()), new, count("+", file.additions), count("\u{2212}", file.deletions)].into_iter().flatten().collect::<Vec<_>>().join(" ")
}

/// The checkbox of a row, and a button that only shows while the row is pointed at.
pub type RowActions = Rc<dyn Fn() -> (El, El)>;

/// One file: a row that opens its diff. What else can be done with it takes the place of the counts while the row is
/// pointed at.
pub fn file_row(file: Signal<FileDiff>, actions: Option<RowActions>, open_file: Option<Rc<dyn Fn(&str)>>) -> El {
    file_in(Site::Panel, file, actions, open_file)
}
pub fn file_in(place: Site, file: Signal<FileDiff>, actions: Option<RowActions>, open_file: Option<Rc<dyn Fn(&str)>>) -> El {
    let open = signal(false);
    let status = memo(move || file.with(|file| status_of(&file.status)));
    // A saved diff past its size may keep no patch at all, only the note that it was cut.
    let can_open = memo(move || file.with(|file| !file.patch.is_empty() || file.binary == Some(true) || file.truncated == Some(true)));
    let (toggle, _) = bare(size::ITEM_RADIUS, -2.0, move || if can_open.peek() { open.update(|open| *open = !*open) });
    let title = memo(move || file.with(|file| match &file.old_path {
        Some(old) => format!("{old} \u{2192} {}", file.path),
        None => file.path.clone(),
    }));
    let head = row().align(Align::Center).gap(2.0).radius(size::ITEM_RADIUS).pad_each(0.0, 0.0, 4.0, 0.0);
    let over = head.hovered();
    let hidden = row().align(Align::Center).gap(2.0);
    let by_key = hidden.focused_by_key();
    let near = memo(move || over.get() || by_key.get());
    head.bg(move || if over.get() { tokens().hover } else { Color::CLEAR });

    let icon = row().size(14.0, 14.0).shrink(0.0).swap(status, |status| {
        let (icon, ink): (_, fn() -> Color) = match status {
            FileStatus::Added => (icons::FILE_PLUS, || tokens().green),
            FileStatus::Deleted => (icons::FILE_MINUS, || tokens().rose),
            FileStatus::Renamed => (icons::FILE_SYMLINK, || tokens().muted),
            FileStatus::Modified => (icons::FILE_DIFF, || tokens().muted),
        };
        klein_look::icon(icon, 14.0).color(ink)
    });
    let name = rich(move || file.with(|file| {
        let (folder, name) = file.path.split_at(file.path.rfind('/').map_or(0, |at| at + 1));
        // A spacing of its own keeps the name from being kerned with the folder: two elements in CSS.
        let style = SpanStyle { strike: file.status == FileDiffStatus::Deleted, tracking: Some(ROW.tracking), ..Default::default() };
        Rich::new().colored(folder, tokens().muted).span(name, style)
    }));
    // The name stays when a long folder has to be cut.
    name.text_as(|| TextStyle { wrap: false, ellipsis: Ellipsis::Start, align: 1.0, ..ROW.style(tokens().foreground) });
    let turned = eased(move || if open.get() { 90.0 } else { 0.0 }, BASE, EASE);
    let counts = diff_stat(move || file.with(|file| file.additions as u32), move || file.with(|file| file.deletions as u32));
    toggle
        .grow()
        .min_w(0.0)
        .min_h(32.0)
        .gap(10.0)
        .align(Align::Center)
        .pad(8.0, 6.0)
        .disabled(memo(move || !can_open.get()))
        .label(move || file.with(row_name))
        .title(title)
        .expanded(open)
        .child(icon)
        .child(row().shrink(1.0).min_w(0.0).gap(8.0).child(row().shrink(1.0).min_w(0.0).child(name)).child_if(memo(move || status.get() == FileStatus::Added), || {
            row().shrink(0.0).child(words("new", Type::new(size::TEXT_META, 20.0)).color(|| tokens().green).one_line())
        }))
        // What is left over goes behind the arrow, without a gap more.
        .child(row().grow().min_w(12.0).child_if(can_open, move || klein_look::icon(icons::CHEVRON_RIGHT, 12.0).color(muted).rotate(move || turned.get()).shrink(0.0)))
        .child(row().shrink(0.0).child(counts).opacity(move || if near.get() { 0.0 } else { 1.0 }));
    head.child(toggle);
    let has_actions = actions.is_some();
    if let Some(actions) = actions {
        let (check, trash) = actions();
        hidden.child(trash);
        head.child(check);
    }
    if let Some(open_file) = open_file {
        hidden.child_if(memo(move || status.get() != FileStatus::Deleted), move || {
            let open_file = open_file.clone();
            icon_button(move || file.with(|file| format!("Open {}", file.path)), icons::EXTERNAL_LINK, 12.0)
                .size(Size::Xs)
                .tip("Open in editor")
                .on_click(move || open_file(&file.peek().path))
                .el()
        });
    }
    if has_actions {
        head.child(hidden.pin(None, Some(0.0), Some(36.0), Some(0.0)).opacity(move || if near.get() { 1.0 } else { 0.0 }));
    }
    col().child(place.pad(col(), EDGE - 8.0, 0.0, EDGE - 8.0, 0.0).child(head)).child_if(open, move || diff_box(place, file))
}

fn diff_box(place: Site, file: Signal<FileDiff>) -> El {
    let note = |text: &'static str| row().pad(12.0, 8.0).child(words(text, Type::new(size::TEXT_META, 20.0).body()).color(muted));
    let parts = move |view: El| col().dynamic(move || {
        let (binary, cut, none) = file.with(|file| (file.binary == Some(true), file.truncated == Some(true), file.patch.is_empty()));
        let mut parts = vec![];
        if binary {
            parts.push(note("Binary file changed."));
        } else if !none || !cut {
            parts.push(diff_in(view, move || file.with(|file| Rc::from(file.patch.as_str())), DiffLook::default()));
        }
        if cut {
            parts.push(note("This diff was cut short; open the file to see all of it."));
        }
        parts
    });
    place.pad(col(), EDGE, 4.0, EDGE, 12.0).child(sideways(520.0, |view| parts(view.selectable())))
}
