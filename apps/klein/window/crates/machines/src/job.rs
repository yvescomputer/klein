//! Commands that the agent of a chat ran on other computers. `klein-dialogs` shows one of them: its output, its files, and what
//! it changed.

use crate::common::*;
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, icons, size, tokens, words};
use klein_model::time;
use klein_wire::*;
use std::rc::Rc;

/// Everything Electron's `toLocaleString()` says of a moment.
fn moment(at: f64) -> String {
    let d = time::local(at);
    time::date_and_clock(&d)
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
