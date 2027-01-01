//! Commands that agents ran on other computers: their output, their files, and what they changed. Also the changes of a chat
//! whose worktree is on another computer.

use crate::common::*;
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, icons, size, tokens, words};
use klein_model::{machine_status::elapsed, shared::worktree_setup::{SetupPhase, setup_message}, time};
use klein_prose::{DiffLook, MAX_ROWS, diff_stat, diff_view};
use klein_wire::*;
use std::{rc::Rc, time::Duration};

/// `small` and `p` of `.mc-content`.
const META: Type = Type::new(size::TEXT_META, 18.75);
const TEXT: Type = Type::new(size::TEXT_UI, 20.25).body();

/// Everything Electron's `toLocaleString()` says of a moment.
fn moment(at: f64) -> String {
    let d = time::local(at);
    time::date_and_clock(&d)
}

/// One action at a time, and what came of it.
#[derive(Clone, Copy)]
struct Action {
    busy: Signal<Option<&'static str>>,
    note: Signal<Option<(bool, String)>>,
    there: Alive,
}
impl Action {
    fn new() -> Action {
        Action { busy: signal(None), note: signal(None), there: Alive::new() }
    }
    /// Whether it may start. Call `end` with what came of it.
    fn start(self, what: &'static str) -> bool {
        if self.busy.peek().is_some() {
            return false;
        }
        self.busy.set(Some(what));
        self.note.set(None);
        true
    }
    fn end(self, r: Result<Option<String>, String>) {
        if !self.there.get() {
            return;
        }
        self.busy.set(None);
        match r {
            Ok(said) => if said.is_some() { self.note.set(said.map(|s| (false, s))) },
            Err(e) => self.note.set(Some((true, e))),
        }
    }
    fn is_busy(self) -> Signal<bool> {
        let busy = self.busy;
        memo(move || busy.get().is_some())
    }
}

fn machine_name(all: &MachineSnapshot, id: &str) -> String {
    match all.machines.iter().find(|m| m.connection.id == id).map(|m| &m.connection) {
        Some(c) if c.kind == ConnectionInfoKind::Local => "this computer".into(),
        Some(c) => c.label.clone(),
        None => "a removed computer".into(),
    }
}
fn job_status(job: &MachineJob) -> String {
    if job.error.is_some() && job.summary.is_none() {
        return "Failed".into();
    }
    match job.summary.as_ref().map(|s| &s.status) {
        None | Some(CommandSummaryStatus::Running) => "Running".into(),
        Some(CommandSummaryStatus::Completed) => "Done".into(),
        Some(CommandSummaryStatus::Failed) => "Failed".into(),
        Some(CommandSummaryStatus::Canceled) => "Stopped".into(),
        Some(other) => other.as_str().to_owned(),
    }
}
fn loaded(app: App) -> Signal<bool> {
    memo(move || app.machines.with(|m| !m.machines.is_empty()))
}

fn log(app: App, job: Signal<Option<MachineJob>>) -> El {
    let Some(MachineJob { id, connection_id, .. }) = job.peek() else { return col() };
    let action = Action::new();
    let (result, error) = (signal(None::<CommandResult>), signal(None::<String>));
    let settled = memo(move || job.with(|j| j.as_ref().and_then(|j| j.summary.as_ref()).is_some_and(|s| s.status != CommandSummaryStatus::Running)));
    let round = signal(0u32);
    let params = Rc::new(move |wait: Option<f64>, cancel: bool| MachineJobParams { connection_id: connection_id.clone(), id: id.clone(), cancel: cancel.then_some(true), wait_ms: wait });
    let asked = params.clone();
    let there = Alive::new();
    fn poll(app: App, asked: Rc<dyn Fn(Option<f64>, bool) -> MachineJobParams>, wait: f64, of: u32, s: Poll) {
        let again = asked.clone();
        app.machines_job(&asked(Some(wait), false)).then(move |r| {
            if !s.there.get() || s.round.peek() != of {
                return;
            }
            let next = match r {
                Ok(r) => {
                    let on = r.status == CommandSummaryStatus::Running;
                    s.error.set(None);
                    s.result.set(Some(r));
                    on.then_some((1200.0, Duration::from_millis(250)))
                }
                Err(e) => {
                    s.error.set(Some(e));
                    (!s.settled.peek()).then_some((0.0, Duration::from_secs(4)))
                }
            };
            if let Some((wait, pause)) = next {
                after(pause, move || if s.there.get() && s.round.peek() == of { poll(app, again, wait, of, s) });
            }
        });
    }
    let s = Poll { result, error, settled, round, there };
    effect(move || {
        settled.get();
        untrack(|| {
            round.update(|n| *n += 1);
            poll(app, asked.clone(), 0.0, round.peek(), s);
        });
    });

    let cwd = memo(move || job.with(|j| j.as_ref().and_then(|j| j.summary.as_ref()).map(|s| s.cwd.clone())).filter(|c| !c.is_empty()));
    let all = spaced();
    all.child_if(memo(move || cwd.with(Option::is_some)), move || words(move || cwd.get().unwrap_or_default(), META).color(muted).selectable().focus_ring(false));
    all.child_if(memo(move || error.with(Option::is_some)), move || big_failure(move || error.get().unwrap_or_default()).selectable().focus_ring(false));
    let high = window_size(this_window());
    let running = memo(move || result.with(|r| r.as_ref().is_some_and(|r| r.status == CommandSummaryStatus::Running)));
    all.child_if(memo(move || result.with(Option::is_some)), move || {
        let text = move || result.with(|r| r.as_ref().map(|r| {
            let cut = if r.truncated { "… earlier output omitted\n" } else { "" };
            let said = if !r.output.is_empty() { &r.output } else if r.status == CommandSummaryStatus::Running { "No output yet" } else { "No output" };
            let all = format!("{cut}{said}");
            // As in a `pre`, the end of the last line starts no other.
            all.strip_suffix('\n').map(str::to_owned).unwrap_or(all)
        })).unwrap_or_default();
        let Scroller { el, view } = scroller(col().pad(12.0, 12.0).child(words(text, Type::new(size::TEXT_META, 20.0).body().mono()).color(foreground).selectable().focus_ring(false)), Bar::PAGE);
        view.focusable().role(Role::Group).label("Command output");
        el.radius(size::CONTROL_RADIUS).bg(|| tokens().well).clip();
        effect(move || {
            let most = (high.get().1 * 0.35).min(320.0);
            el.max_h(most);
            view.max_h(most);
        });
        el
    });
    let busy = action.is_busy();
    let cancel = params.clone();
    all.child_if(running, move || {
        let cancel = cancel.clone();
        row().child(Button::new("Stop command").variant(Variant::Danger).icon(icons::SQUARE, 12.0).disabled(busy).on_click(move || {
            if action.start("Stopping…") {
                app.machines_job(&cancel(None, true)).then(move |r| action.end(r.map(|r| {
                    if there.get() {
                        result.set(Some(r));
                    }
                    None
                })));
            }
        }).el())
    });
    all.child_if(memo(move || !running.get() && result.with(Option::is_some)), move || {
        let params = params.clone();
        let how = words(move || result.with(|r| r.as_ref().map(|r| r.exit_code.map_or_else(|| r.status.as_str().to_owned(), |c| format!("Exit {}", klein_model::js::number(c))))).unwrap_or_default(), META).color(muted).role(Role::Status).live(Say::Polite).selectable().focus_ring(false);
        row().wrap().align(Align::Center).gap(10.0).child(how.grow()).each(move || result.with(|r| r.as_ref().map(|r| r.artifacts.clone())).unwrap_or_default(), String::clone, move |name| {
            let (name, params) = (name.peek(), params.clone());
            Button::new(name.clone()).icon(icons::DOWNLOAD, 14.0).disabled(busy).on_click(move || {
                let MachineJobParams { connection_id, id, .. } = params(None, false);
                if action.start("Saving artifact…") {
                    app.machines_artifact(&MachineArtifactParams { connection_id, id, name: name.clone() }).then(move |r| action.end(r.map(|path| path.filter(|p| !p.is_empty()).map(|p| format!("Saved {p}")))));
                }
            }).el()
        })
    });
    let line = memo(move || action.busy.get().map(|b| (false, b.to_owned())).or_else(|| action.note.get()));
    all.child_if(memo(move || line.with(Option::is_some)), move || col().swap(memo(move || line.with(|l| l.as_ref().is_some_and(|l| l.0))), move |bad| {
        let text = words(move || line.get().map(|l| l.1).unwrap_or_default(), TEXT).selectable().focus_ring(false);
        if bad { text.color(|| tokens().danger).role(Role::Alert) } else { text.color(muted).role(Role::Status).live(Say::Polite) }
    }))
}
#[derive(Clone, Copy)]
struct Poll {
    result: Signal<Option<CommandResult>>,
    error: Signal<Option<String>>,
    settled: Signal<bool>,
    round: Signal<u32>,
    there: Alive,
}
/// 16 between parts, 12 in a narrow window.
fn spaced() -> El {
    let (e, narrow) = (col(), narrower(620.0));
    effect(move || _ = e.gap(if narrow.get() { 12.0 } else { 16.0 }));
    e
}

/// What a chat or a command changed in its worktree, compared with the folder that was cut from, and bringing it back there.
/// `edge` is the room at both sides; `discarded` where the worktree can be thrown away: it is not the one a chat works in.
fn changes<M>(app: App, link: Signal<WorkspaceLink>, refresh: impl Prop<u32, M>, edge: f32, discarded: Option<Rc<dyn Fn()>>) -> El {
    let action = Action::new();
    let there = Alive::new();
    let (review, error, comparing, tick) = (signal(None::<MachineReviewResult>), signal(None::<String>), signal(true), signal(0u32));
    let refresh_key = live(refresh, 0);
    let id = memo(move || link.with(|l| l.id.clone()));
    let round = signal(0u32);
    effect(move || {
        let id = id.get();
        _ = (tick.get(), refresh_key.get());
        untrack(|| {
            round.update(|n| *n += 1);
            let of = round.peek();
            comparing.set(true);
            app.machines_review(&MachineReviewParams { id }).then(move |r| {
                if !there.get() || round.peek() != of {
                    return;
                }
                match r {
                    Ok(r) => {
                        review.set(Some(r));
                        error.set(None);
                    }
                    Err(e) => {
                        review.set(None);
                        error.set(Some(e));
                    }
                }
                comparing.set(false);
            });
        });
    });
    // Undo must not race a comparison against the previous versions of the files.
    let blocked = memo(move || action.busy.get().is_some() || comparing.get());
    let compare = move || tick.update(|n| *n += 1);
    let apply = move |from: String, to: String, undo: bool| {
        if !action.start(if undo { "Undoing" } else { "Applying" }) {
            return;
        }
        let l = link.peek();
        app.machines_apply(&MachineApplyParams { id: l.id, from, to, undo: Some(undo) }).then(move |r| {
            if !there.get() {
                return;
            }
            action.end(r.and_then(|r| {
                if !r.conflicts.is_empty() {
                    return Err(format!("Local changes overlap in {}", r.conflicts.join(", ")));
                }
                compare();
                Ok(Some(if undo { "Undone.".into() } else { format!("Applied to {}.", l.origin_cwd) }))
            }));
        });
    };
    let count = memo(move || review.with(|r| r.as_ref().map_or(0, |r| r.rows.len())));
    let computer = memo(move || app.machines.with(|m| machine_name(m, &link.with(|l| l.connection_id.clone()))));
    let meta = Type::new(size::TEXT_META, 20.0);
    // `padding: 4px var(--panel-x)` counts for nothing outside of the side panel, where there is no `--panel-x`.
    let room = move |y: f32| if edge > 0.0 { y } else { 0.0 };

    let top = row().align(Align::Center).gap(10.0).min_h(36.0).pad_each(edge, room(4.0), room(14.0), 0.0).children([
        klein_look::icon(icons::GIT_BRANCH, 14.0).color(muted).shrink(0.0),
        words(move || link.with(|l| l.workspace.branch.clone()), Type::UI.weight(size::MEDIUM)).color(foreground).one_line().min_w(0.0).shrink(1.0),
        col().grow(),
    ]).child_if(blocked, || spinner(12.0).color(muted)).child(
        IconButton::painted("Refresh", |ink| klein_look::icon(icons::REFRESH_CW, 14.0).color(ink)).tip("Refresh").disabled(blocked).on_click(compare).el(),
    );

    let origin = move || link.with(|l| l.origin_cwd.clone());
    let whence = Tip::title(words(move || format!("Worktree on {}{}", computer.get(), link.with(|l| l.checkpoint.as_ref().map(|c| format!(", as of {}", moment(c.saved_at)))).unwrap_or_default()), meta).color(muted), move || format!("From {}", origin()));
    let undo = memo(move || link.with(|l| l.undo.as_ref().map(|u| (u.from.clone(), u.to.clone()))));
    let can = memo(move || review.with(|r| r.as_ref().is_some_and(|r| r.conflicts.is_empty())));
    let acts = row().wrap().align(Align::Center).gap(12.0).pad_each(edge, room(4.0), edge, room(8.0)).child(whence)
        .child_if(memo(move || undo.with(Option::is_some)), move || Button::new("Undo").icon(icons::UNDO2, 12.0).disabled(blocked).tip(move || format!("Take the applied changes back out of {}", origin())).on_click(move || if let Some((from, to)) = undo.peek() { apply(from, to, true) }).el())
        .child_if(memo(move || count.get() > 0), move || Button::new("Apply here").disabled(move || blocked.get() || !can.get()).tip(move || format!("To {}", origin())).lead(move |ink| {
            col().size(12.0, 12.0).swap(memo(move || action.busy.get() == Some("Applying")), move |on| if on { spinner(12.0).color(ink) } else { klein_look::icon(icons::GIT_MERGE, 12.0).color(ink) })
        }).on_click(move || if let Some(r) = review.peek() { apply(r.from, r.to, false) }).el());
    acts.justify(Justify::Between);

    let wrong = memo(move || {
        let mut all: Vec<String> = error.get().into_iter().collect();
        all.extend(link.with(|l| l.checkpoint_error.as_ref().filter(|e| !e.is_empty()).map(|e| format!("Couldn’t bring over the latest changes: {e}"))));
        all.extend(review.with(|r| r.as_ref().filter(|r| !r.conflicts.is_empty()).map(|r| {
            format!("{} changed in both places. Resolve {} before applying.", r.conflicts.join(", "), if r.conflicts.len() == 1 { "it" } else { "them" })
        })));
        all
    });
    let pad = move |e: El| e.pad_each(edge, room(4.0), room(14.0), room(4.0));
    let gap = |e: El| col().pad(0.0, 4.0).child(e);
    let errors = col().each(move || wrong.get(), String::clone, move |s| gap(pad(col()).child(words(s, Type::META).color(|| tokens().rose).selectable().focus_ring(false).role(Role::Alert))));
    let note = col().child_if(memo(move || action.note.with(Option::is_some)), move || gap(col().swap(memo(move || action.note.with(|n| n.as_ref().is_some_and(|n| n.0))), move |bad: bool| {
        let text = words(move || action.note.get().map(|n| n.1).unwrap_or_default(), Type::META).selectable().focus_ring(false).grow();
        if !bad {
            return pad(row()).child(text.color(|| tokens().green).role(Role::Status).live(Say::Polite));
        }
        let gone = IconButton::painted("Dismiss", |ink| klein_look::icon(icons::X, 12.0).color(ink)).size(Size::Xs).tip("Dismiss").on_click(move || action.note.set(None)).el();
        pad(row().gap(8.0)).children([text.color(|| tokens().rose).role(Role::Alert), gone])
    })));

    let how_many = move || match (review.with(Option::is_some), count.get()) {
        (false, _) => if comparing.get() { "Comparing files…" } else { "" }.into(),
        (true, 0) => "No changes".to_owned(),
        (true, 1) => "1 changed file".into(),
        (true, n) => format!("{n} changed files"),
    };
    let sum = move |f: fn(&FileDiff) -> f64| review.with(|r| r.as_ref().map_or(0.0, |r| r.rows.iter().map(f).sum::<f64>())) as u32;
    let summary = row().wrap().align(Align::Center).gap_xy(12.0, 0.0).pad(edge, 4.0).children([words(how_many, meta).color(muted).role(Role::Status).live(Say::Polite), diff_stat(move || sum(|f| f.additions), move || sum(|f| f.deletions)), col().grow()]);
    if let Some(discarded) = discarded {
        // Words that only change their ink.
        let e = item_button(Kind::Inline, blocked, move || {
            let l = link.peek();
            let discarded = discarded.clone();
            confirm(app, ConfirmDialog::new("Remove this worktree?", format!("Deletes the files and any changes you didn’t apply in {}. The original folder is untouched.", l.workspace.cwd), "Remove", move || {
                if action.start("Removing") {
                    let discarded = discarded.clone();
                    app.machines_discard(&MachineDiscardParams { id: l.id.clone(), ..Default::default() }).then(move |r| {
                        let gone = r.is_ok();
                        action.end(r.map(|()| None));
                        if gone && there.get() {
                            discarded();
                        }
                    });
                }
            }).danger(), || ());
        }, |feel| vec![words("Remove worktree…", meta).color(move || if feel.off() { tokens().muted } else if feel.hover() { tokens().danger } else { tokens().muted })]);
        summary.child(e.h(24.0).align(Align::Center).opacity(move || if blocked.get() { size::DISABLED_OPACITY } else { 1.0 }));
    }

    let files = col().child_if(memo(move || count.get() > 0), move || {
        col().pad(0.0, 4.0).each(move || review.with(|r| r.as_ref().map(|r| r.rows.iter().take(MAX_ROWS).cloned().collect::<Vec<_>>())).unwrap_or_default(), |f| f.path.clone(), move |f| file_row(f, edge))
            .child_if(memo(move || count.get() > MAX_ROWS), move || col().pad(edge, room(8.0)).child(words(move || format!("{} more not listed. Applying includes them.", count.get().saturating_sub(MAX_ROWS)), meta).color(muted)))
    });
    let commits = memo(move || review.with(|r| r.as_ref().and_then(|r| r.commits.clone())).unwrap_or_default());
    col().children([top, acts, errors, note, summary, files]).child_if(memo(move || !commits.with(Vec::is_empty)), move || {
        col().pad(edge, room(8.0)).dynamic(move || commits.get().into_iter().map(|c| words(c, meta).color(muted)).collect())
    }).pad_each(0.0, 0.0, 0.0, 20.0)
}

/// One file: a row that opens its diff.
fn file_row(file: Signal<FileDiff>, edge: f32) -> El {
    let open = signal(false);
    // A saved diff past its size may keep no patch at all, only the note that it was cut.
    let can_open = memo(move || file.with(|f| !f.patch.is_empty() || f.binary == Some(true) || f.truncated == Some(true)));
    let status = memo(move || file.with(|f| f.status.as_str().to_owned()));
    let added = memo(move || status.with(|s| s == "added"));
    let turned = klein_look::motion::eased(move || if open.get() { 90.0 } else { 0.0 }, klein_look::motion::BASE, klein_look::motion::EASE);
    let head = item_button(Kind::Row, memo(move || !can_open.get()), move || open.update(|o| *o = !*o), |_| {
        let icon = row().size(14.0, 14.0).shrink(0.0).swap(status, |s: String| {
            let (icon, ink): (_, Out) = match s.as_str() {
                "added" => (icons::FILE_PLUS, || tokens().green),
                "deleted" => (icons::FILE_MINUS, || tokens().rose),
                "renamed" => (icons::FILE_SYMLINK, muted),
                _ => (icons::FILE_DIFF, muted),
            };
            klein_look::icon(icon, 14.0).color(ink)
        });
        let name = rich(move || file.with(|f| {
            let (folder, name) = f.path.split_at(f.path.rfind('/').map_or(0, |at| at + 1));
            // A spacing of its own keeps the name from being kerned with the folder: two elements in CSS.
            Rich::new().colored(folder, tokens().muted).span(name, SpanStyle { strike: f.status == FileDiffStatus::Deleted, tracking: Some(Type::UI.tracking), ..Default::default() })
        }));
        // The name stays when a long folder has to be cut.
        name.text_as(|| TextStyle { wrap: false, ellipsis: Ellipsis::Start, ..Type::UI.style(tokens().foreground) });
        let end = row().gap(10.0).align(Align::Center).grow().shrink(0.0)
            .child_if(added, || row().offset((-2.0, 0.0)).child(words("new", Type::new(size::TEXT_META, 20.0)).color(|| tokens().green)))
            .child_if(can_open, move || klein_look::icon(icons::CHEVRON_RIGHT, 12.0).color(muted).rotate(move || turned.get()).shrink(0.0))
            .child(col().grow());
        vec![icon, row().shrink(1.0).min_w(0.0).child(name), end, diff_stat(move || file.with(|f| f.additions as u32), move || file.with(|f| f.deletions as u32))]
    });
    head.grow().min_w(0.0).min_h(32.0).gap(10.0).pad(8.0, 6.0).expanded(open).opacity(1.0).label(move || file.with(|f| {
        let count = |sign: &str, n: f64| if n > 0.0 { format!("{sign}{}", klein_model::js::number(n)) } else { String::new() };
        format!("{}{}{}{}", f.path, if f.status == FileDiffStatus::Added { " new " } else { "" }, count("+", f.additions), count("\u{2212}", f.deletions))
    }));
    Tip::title(head, move || file.with(|f| f.old_path.as_ref().map_or_else(|| f.path.clone(), |old| format!("{old} → {}", f.path))));
    // The whole row lights up, and its button ends a little before it.
    let lit = row().pad_each(0.0, 0.0, 4.0, 0.0).radius(size::ITEM_RADIUS).child(head);
    let over = lit.hovered();
    lit.bg(move || if over.get() { tokens().hover } else { Color::CLEAR });
    col().child(row().pad((edge - 8.0).max(0.0), 0.0).child(lit.grow().min_w(0.0))).child_if(open, move || {
        let said = |s: &str| col().pad(12.0, 8.0).child(words(s.to_owned(), Type::new(size::TEXT_META, 20.0).body()).color(muted));
        let parts = col().dynamic(move || {
            let (binary, cut, none) = file.with(|f| (f.binary == Some(true), f.truncated == Some(true), f.patch.is_empty()));
            let mut parts = vec![];
            if binary {
                parts.push(said("Binary file changed."));
            } else if !none || !cut {
                parts.push(diff_view(move || file.with(|f| Rc::from(f.patch.as_str())), DiffLook::default()));
            }
            if cut {
                parts.push(said("This diff was cut short; open the file to see all of it."));
            }
            parts
        });
        col().pad_each(edge, 4.0, edge, 12.0).child(col().max_h(520.0).scroll().radius(size::RADIUS_MD).bg(|| tokens().card).selectable().focus_ring(false).child(parts))
    })
}

/// Commands the agent of a chat ran on other computers, in what belongs to the chat. A click opens the output.
pub fn remote_jobs<M>(app: App, chat: impl Prop<Option<String>, M>, opened: impl Fn() + 'static) -> El {
    let (chat, opened) = (live(chat, None), Rc::new(opened));
    let jobs = memo(move || {
        let Some(chat) = chat.get() else { return vec![] };
        app.machines.with(|m| m.jobs.iter().filter(|j| j.chat_id.as_ref() == Some(&chat)).take(12).cloned().collect::<Vec<_>>())
    });
    col().child_if(memo(move || !jobs.with(Vec::is_empty)), move || {
        let opened = opened.clone();
        col().role(Role::Group).label("Commands on other computers").child(col().pad(10.0, 4.0).child(words("On other computers", Type::new(size::TEXT_META, 20.0)).color(muted))).each(move || jobs.get(), |j| j.id.clone(), move |j| {
            let (opened, id) = (opened.clone(), j.peek().id);
            let e = item_button(Kind::Row, false, move || {
                opened();
                app.remote_job.set(Some(id.clone()));
            }, |feel| {
                let what = words(move || j.with(|j| j.summary.as_ref().map_or("Command".into(), |s| s.executable.clone())), Type::UI).color(move || if feel.hover() { tokens().foreground } else { tokens().secondary }).one_line();
                let at = words(move || app.machines.with(|m| machine_name(m, &j.with(|j| j.connection_id.clone()))), Type::new(size::TEXT_META, 20.0)).color(muted).one_line().min_w(0.0).shrink(1.0);
                let how = memo(move || j.with(job_status));
                vec![
                    klein_look::icon(icons::TERMINAL, 14.0).color(muted).shrink(0.0),
                    row().grow().min_w(0.0).gap(8.0).children([what, at]),
                    words(how, Type::new(size::TEXT_META, 20.0).tabular()).color(move || if how.with(|h| h == "Failed") { tokens().rose } else { tokens().muted }).one_line().shrink(0.0),
                ]
            }).min_h(30.0).pad(10.0, 5.0).gap(10.0).radius(size::RADIUS_MD);
            Tip::title(e, move || moment(j.with(|j| j.started_at)))
        })
    })
}

/// One of those commands: its output, its files, and what it changed.
pub fn remote_job_dialog(app: App, id: &str, closed: impl Fn() + 'static) -> Overlay {
    let (done, of) = (modal(app), id.to_owned());
    let ready = loaded(app);
    let job = memo(move || app.machines.with(|m| m.jobs.iter().find(|j| j.id == of).cloned()));
    let title = memo(move || {
        let what = job.with(|j| j.as_ref().and_then(|j| j.summary.as_ref()).map_or("Command".into(), |s| s.executable.clone()));
        job.with(|j| j.as_ref().map(|j| app.machines.with(|m| machine_name(m, &j.connection_id)))).filter(|_| ready.get()).map_or(what.clone(), |at| format!("{what} on {at}"))
    });
    app.load_machines();
    Dialog::new(title).width(640.0).on_close(move || {
        done();
        closed();
    }).open(move |close| {
        let inside = col().swap(memo(move || (ready.get(), job.with(Option::is_some))), move |(ready, there)| match (ready, there) {
            (false, _) => words("Loading…", TEXT).color(muted).role(Role::Status),
            (true, false) => words("Klein no longer has this command.", TEXT).color(muted).selectable().focus_ring(false),
            (true, true) => about(app, job),
        });
        let s = scroller(inside, Bar::PAGE);
        col().gap(12.0).children([dialog_head(title, Some(icons::TERMINAL), [], signal(true), close.act()), s.el.min_h(0.0)])
    })
}
fn about(app: App, job: Signal<Option<MachineJob>>) -> El {
    let when = move || job.with(|j| j.as_ref().map(|j| {
        let took = j.summary.as_ref().and_then(|s| s.ended_at.map(|end| format!(" · took {}", elapsed(end - s.started_at)))).unwrap_or_default();
        format!("{}{took}", moment(j.started_at))
    })).unwrap_or_default();
    let all = spaced().child(facts(when, META, muted));
    let failed = memo(move || job.with(|j| j.as_ref().filter(|j| j.summary.is_none()).and_then(|j| j.error.clone()).filter(|e| !e.is_empty())));
    all.child(col().swap(memo(move || failed.with(Option::is_some)), move |bad| if bad { words(move || failed.get().unwrap_or_default(), TEXT).color(|| tokens().danger).selectable().focus_ring(false).role(Role::Alert) } else { log(app, job) }));
    let link = memo(move || {
        let at = job.with(|j| j.as_ref().and_then(|j| j.workspace_id.clone()))?;
        app.machines.with(|m| m.workspaces.iter().find(|w| w.id == at).cloned())
    });
    let computer = memo(move || link.with(|l| l.as_ref().map(|l| app.machines.with(|m| machine_name(m, &l.connection_id)))).unwrap_or_default());
    // The question a chat asks too, for a command whose worktree went without files.
    let kept = memo(move || link.with(|l| l.as_ref().and_then(|l| l.withheld.as_ref()).map(|w| w.files.clone())));
    all.child_if(memo(move || kept.with(Option::is_some)), move || {
        let asked = move || setup_message(&WorktreeSetupReport { computer: Some(computer.get()), withheld: Some(WorktreeSetupReportWithheld { files: kept.get().unwrap_or_default(), ..Default::default() }), ..Default::default() }, &SetupPhase::None).1;
        let answer = move |send: bool| if let Some(l) = link.peek() { app.answer_secrets(&l.id, &computer.peek(), send) };
        spaced().children([
            words(asked, TEXT).color(muted).selectable().focus_ring(false),
            row().wrap().align(Align::Center).gap(10.0).children([Button::new("Send").on_click(move || answer(true)).el(), Button::new("Don’t send").variant(Variant::Ghost).on_click(move || answer(false)).el()]),
        ])
    });
    let shown = signal(false);
    all.child_if(memo(move || link.with(Option::is_some) && job.with(|j| j.as_ref().is_some_and(|j| j.setup != Some(true)))), move || col().swap(shown, move |on| {
        if on {
            let now = memo(move || link.get().unwrap_or_default());
            return changes(app, now, 0u32, 0.0, Some(Rc::new(move || shown.set(false))));
        }
        row().child(Button::new("Review its changes").on_click(move || shown.set(true)).el())
    }))
}

/// The Changes of a chat whose worktree isn't in the project's own repository: `id` is that worktree's. In the side panel.
pub fn worktree_changes<M>(app: App, id: &str, refresh: impl Prop<u32, M>) -> El {
    const EDGE: f32 = 20.0;
    let (of, ready, refresh) = (id.to_owned(), loaded(app), live(refresh, 0));
    app.load_machines();
    let link = memo(move || app.machines.with(|m| m.workspaces.iter().find(|w| w.id == of).cloned()));
    let empty = |s: &str| col().pad(EDGE, 12.0).child(words(s.to_owned(), Type::UI).color(muted).max_w(385.0));
    let all = col().swap(memo(move || (ready.get(), link.with(Option::is_some))), move |(ready, there)| match (ready, there) {
        (false, _) => empty("Loading…").role(Role::Status),
        (true, false) => empty("Klein no longer has this worktree."),
        (true, true) => changes(app, memo(move || link.get().unwrap_or_default()), refresh, EDGE, None),
    });
    scroller(all, Bar::PAGE).el.grow().min_h(0.0)
}
