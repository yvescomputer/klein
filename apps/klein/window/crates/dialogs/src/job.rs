//! A command a chat's agent ran on another computer: what it printed, its files, and what it changed.

use crate::{Parts, common::*, moving::{SMALL, failed, said, same_line}};
use hayai::*;
use klein_app::App;
use klein_kit::{Button, Dialog, Variant, dialog_head, facts};
use klein_look::{Type, icons, size, tokens, words};
use klein_model::{machine_status::elapsed, shared::worktree_setup::{SetupPhase, setup_message}, time};
use klein_wire::*;
use std::{cell::Cell, rc::Rc, time::Duration};

pub fn watch(app: App, parts: Parts) {
    follow(app, move || app.remote_job.get(), move || app.remote_job.set(None), move |id, done| job(app, id, parts.clone(), move || done()));
}

fn computer(s: &MachineSnapshot, id: &str) -> String {
    match s.machines.iter().map(|m| &m.connection).find(|c| c.id == id) {
        Some(c) if c.kind == ConnectionInfoKind::Local => "this computer".into(),
        Some(c) => c.label.clone(),
        None => "a removed computer".into(),
    }
}

fn job(app: App, id: String, parts: Parts, done: impl Fn() + 'static) -> Overlay {
    let of = {
        let id = id.clone();
        move || app.machines.with(|m| m.jobs.iter().find(|j| j.id == id).cloned())
    };
    let o = of.clone();
    let title = move || {
        let Some(j) = o() else { return "Command".to_string() };
        format!("{} on {}", j.summary.as_ref().map_or("Command", |s| &s.executable), app.machines.with(|m| computer(m, &j.connection_id)))
    };
    Dialog::new(title.clone()).width(640.0).bare().on_close(done).open(move |close| {
        let now = memo(of);
        let state = memo(move || (app.machines.with(|m| !m.machines.is_empty()), now.with(Option::is_some)));
        let content = col().swap(state, move |s: (bool, bool)| match s {
            (false, _) => said("Loading\u{2026}").role(Role::Status),
            (_, false) => said("Klein no longer has this command."),
            _ => shown(app, now, &parts),
        });
        col().shrink(1.0).min_h(0.0).pad(0.0, 20.0).children([inset(dialog_head(title, Some(icons::TERMINAL), [], signal(true), close.act())), scrolling(content, 20.0, 12.0, 0.0).0])
    })
}

fn shown(app: App, job: Signal<Option<MachineJob>>, parts: &Parts) -> El {
    let get = move || job.get().unwrap_or_default();
    let link = memo(move || app.machines.with(|m| job.with(|j| j.as_ref().and_then(|j| m.workspaces.iter().find(|w| Some(&w.id) == j.workspace_id.as_ref()).cloned()))));
    let about = move || {
        let j = get();
        let took = j.summary.and_then(|s| s.ended_at.map(|e| format!(" \u{b7} took {}", elapsed(e - s.started_at))));
        format!("{}{}", time::date_and_clock(&time::local(j.started_at)), took.unwrap_or_default())
    };
    let lost = memo(move || job.with(|j| j.as_ref().is_some_and(|j| j.summary.is_none() && j.error.as_ref().is_some_and(|e| !e.is_empty()))));
    let wrong = move || get().error.unwrap_or_default();
    let withheld = memo(move || link.with(|l| l.as_ref().and_then(|l| l.withheld.as_ref().map(|w| (l.id.clone(), l.connection_id.clone(), w.files.clone())))));
    let (review, parts) = (signal(false), parts.clone());
    let can = memo(move || link.with(Option::is_some) && job.with(|j| j.as_ref().is_some_and(|j| j.setup != Some(true))));
    col().children([
        facts(about, SMALL, || tokens().muted),
        col().swap(lost, move |lost: bool| if lost { failed(wrong).pad_each(0.0, 16.0, 0.0, 0.0) } else { log(app, job) }),
        // The question its chat asks too, for a command whose worktree went without some files.
        col().swap(withheld, move |w: Option<(String, String, Vec<String>)>| {
            let Some((id, at, files)) = w else { return nothing() };
            let to = app.machines.with(|m| computer(m, &at));
            let report = WorktreeSetupReport { computer: Some(to.clone()), withheld: Some(WorktreeSetupReportWithheld { files, ..Default::default() }), ..Default::default() };
            let answer = move |send: bool| {
                let (id, to) = (id.clone(), to.clone());
                move || app.answer_secrets(&id, &to, send)
            };
            col().gap(16.0).pad_each(0.0, 16.0, 0.0, 0.0).children([said(setup_message(&report, &SetupPhase::None).1), same_line([Button::new("Send").on_click(answer(true)).el(), Button::new("Don\u{2019}t send").variant(Variant::Ghost).on_click(answer(false)).el()])])
        }),
        col().swap(memo(move || (can.get(), review.get())), move |(can, open): (bool, bool)| {
            if !can {
                return nothing();
            }
            if !open {
                return row().pad_each(0.0, 16.0, 0.0, 0.0).child(Button::new("Review its changes").on_click(move || review.set(true)).el());
            }
            let last = link.peek().unwrap_or_default();
            let at = last.connection_id.clone();
            let whose = memo(move || app.machines.with(|m| computer(m, &at)));
            col().pad_each(0.0, 16.0, 0.0, 0.0).child((parts.changes)(app, memo(move || link.get().unwrap_or_else(|| last.clone())), whose, Some(Rc::new(move || review.set(false)))))
        }),
    ])
}

/// What it printed. It is read again as long as it runs.
fn log(app: App, job: Signal<Option<MachineJob>>) -> El {
    let first = job.peek().unwrap_or_default();
    let (id, at) = (first.id, first.connection_id);
    let (result, error, busy, note) = (signal(None::<CommandResult>), signal(String::new()), signal(String::new()), signal(None::<(String, bool)>));
    let settled = memo(move || job.with(|j| j.as_ref().and_then(|j| j.summary.as_ref()).is_some_and(|s| s.status != CommandSummaryStatus::Running)));
    let turn = Rc::new(Cell::new(0u32));
    let there: Rc<dyn Fn() -> bool> = Rc::new(here());
    #[derive(Clone)]
    struct Poll {
        app: App,
        id: String,
        at: String,
        result: Signal<Option<CommandResult>>,
        error: Signal<String>,
        settled: Signal<bool>,
        turn: Rc<Cell<u32>>,
        mine: u32,
        there: Rc<dyn Fn() -> bool>,
    }
    impl Poll {
        fn ask(self, wait: f64) {
            let p = MachineJobParams { connection_id: self.at.clone(), id: self.id.clone(), cancel: None, wait_ms: Some(wait) };
            self.app.machines_job(&p).then(move |r| {
                if !(self.there)() || self.turn.get() != self.mine {
                    return;
                }
                let (rest, wait) = match r {
                    Ok(r) => {
                        self.error.set(String::new());
                        let on = r.status == CommandSummaryStatus::Running;
                        self.result.set(Some(r));
                        if !on {
                            return;
                        }
                        (250, 1200.0)
                    }
                    Err(e) => {
                        self.error.set(e);
                        if self.settled.peek() {
                            return;
                        }
                        (4000, 0.0)
                    }
                };
                after(Duration::from_millis(rest), move || if (self.there)() && self.turn.get() == self.mine { self.ask(wait) });
            });
        }
    }
    let poll = Poll { app, id: id.clone(), at: at.clone(), result, error, settled, turn: turn.clone(), mine: 0, there: there.clone() };
    effect(move || {
        settled.get();
        turn.set(turn.get() + 1);
        Poll { mine: turn.get(), ..poll.clone() }.ask(0.0);
    });

    let text = move || result.with(|r| r.as_ref().map(|r| {
        let none = if r.status == CommandSummaryStatus::Running { "No output yet" } else { "No output" };
        // A last end of line begins no line of its own.
        let output = r.output.strip_suffix('\n').unwrap_or(&r.output);
        format!("{}{}", if r.truncated { "\u{2026} earlier output omitted\n" } else { "" }, if r.output.is_empty() { none } else { output })
    }).unwrap_or_default());
    let output = move || {
        let inner = col().pad(12.0, 12.0).child(words(text, Type::new(size::TEXT_CODE, size::TEXT_CODE * 1.6).mono()).color(|| tokens().foreground).selectable());
        let (e, view) = scrolling(inner, 0.0, 0.0, 0.0);
        view.focusable().role(Role::ScrollArea).label("Command output");
        part_high(e.radius(size::CONTROL_RADIUS).bg(|| tokens().well), 0.35, 320.0)
    };
    let running = memo(move || result.with(|r| r.as_ref().map(|r| r.status == CommandSummaryStatus::Running)));
    let off = memo(move || !busy.with(String::is_empty));
    let foot = move |on: Option<bool>| {
        let (id, at, there) = (id.clone(), at.clone(), there.clone());
        match on {
            None => nothing(),
            Some(true) => row().pad_each(0.0, 16.0, 0.0, 0.0).child(Button::new("Stop command").variant(Variant::Danger).icon(icons::SQUARE, 12.0).disabled(off).on_click(move || {
                busy.set("Stopping\u{2026}".into());
                note.set(None);
                let there = there.clone();
                app.machines_job(&MachineJobParams { connection_id: at.clone(), id: id.clone(), cancel: Some(true), wait_ms: None }).then(move |r| if there() {
                    match r {
                        Ok(r) => result.set(Some(r)),
                        Err(e) => note.set(Some((e, true))),
                    }
                    busy.set(String::new());
                });
            }).el()),
            Some(false) => {
                let r = result.peek().unwrap_or_default();
                let end = r.exit_code.map_or_else(|| r.status.as_str().to_string(), |c| format!("Exit {c}"));
                let files = r.artifacts.into_iter().map(|name| {
                    let there = there.clone();
                    let (id, at, file) = (id.clone(), at.clone(), name.clone());
                    Button::new(name).icon(icons::DOWNLOAD, 14.0).disabled(off).on_click(move || {
                        busy.set("Saving artifact\u{2026}".into());
                        note.set(None);
                        let there = there.clone();
                        app.machines_artifact(&MachineArtifactParams { connection_id: at.clone(), id: id.clone(), name: file.clone() }).then(move |r| if there() {
                            match r {
                                Ok(Some(path)) => note.set(Some((format!("Saved {path}"), false))),
                                Ok(None) => {}
                                Err(e) => note.set(Some((e, true))),
                            }
                            busy.set(String::new());
                        });
                    }).el()
                });
                same_line([words(end, SMALL).color(|| tokens().muted).selectable().role(Role::Status).grow()].into_iter().chain(files)).pad_each(0.0, 16.0, 0.0, 0.0)
            }
        }
    };
    let cwd = memo(move || job.with(|j| j.as_ref().and_then(|j| j.summary.as_ref()).map(|s| s.cwd.clone()).filter(|c| !c.is_empty())));
    let apart = |e: El| e.pad_each(0.0, 16.0, 0.0, 0.0);
    let line = memo(move || if off.get() { Some((busy.get(), false)) } else { note.get() });
    col().children([
        col().swap(cwd, move |c: Option<String>| c.map_or_else(nothing, |c| apart(words(c, SMALL).color(|| tokens().muted).selectable()))),
        col().child_if(memo(move || !error.with(String::is_empty)), move || apart(failed(error))),
        col().child_if(memo(move || running.with(Option::is_some)), move || apart(col().child(output()))),
        col().swap(running, foot),
        col().swap(line, move |l: Option<(String, bool)>| match l {
            None => nothing(),
            Some((s, true)) => apart(failed(s)),
            Some((s, false)) => apart(said(s).role(Role::Status).live(Say::Polite)),
        }),
    ])
}
