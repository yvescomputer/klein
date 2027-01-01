//! The worktrees Klein made that nothing uses any more, each to be removed with its branch.

use crate::common::*;
use hayai::*;
use klein_app::App;
use klein_kit::{Button, ConfirmDialog, Dialog, Size, Tip, Variant, dialog_actions, dialog_error, dialog_head, spinner};
use klein_look::{Type, icons, tokens, words};
use klein_model::{shared::worktree_setup::orphan_losses, state::{format_age_ago, shorten_path}, time::now};
use klein_wire::OrphanWorktree;
use std::{cell::{Cell, RefCell}, collections::HashSet, rc::Rc};

pub fn watch(app: App) {
    follow(app, move || app.worktrees_open.get().then_some(()), move || app.worktrees_open.set(false), move |(), done| worktrees(app, None, move || done()));
}

/// What removing it would lose first, as a warning, then where it came from and when, and its branch last, where being cut off
/// costs least.
fn about(app: App, o: &OrphanWorktree, with_project: bool) -> Vec<(String, bool)> {
    let age = o.modified_at.map(|at| (format_age_ago(now() - at), false));
    if o.detached == Some(true) {
        let gone = if o.repo_gone == Some(true) { "repository gone" } else { "not a git worktree" };
        return [(gone.to_string(), true)].into_iter().chain(age).collect();
    }
    let mut all = vec![];
    if o.missing == Some(true) {
        all.push(("folder already gone".to_string(), false));
    }
    if o.unowned == Some(true) {
        all.push(("may be another Klein's".into(), true));
    }
    if o.dirty {
        all.push((if o.workspace_id.is_some() { "changes not applied" } else { "uncommitted changes" }.into(), true));
    }
    if let Some(c) = &o.computer {
        all.push((format!("on {c}"), false));
    }
    if o.unmerged > 0.0 {
        all.push((format!("{} unmerged {}", o.unmerged, if o.unmerged == 1.0 { "commit" } else { "commits" }), true));
    }
    if with_project {
        let name = app.projects.with(|p| p.iter().find(|p| Some(&p.id) == o.project_id.as_ref()).map(|p| p.name.clone()));
        all.push((name.or_else(|| o.repo.as_ref().map(|r| leaf(r).to_string())).unwrap_or_else(|| "unknown repository".into()), false));
    }
    all.extend(age);
    if let Some(b) = &o.branch {
        // A chat's branch is its folder's name over again (web-app-7542f81d, klein/7542f81d).
        let own = b.strip_prefix("klein/").is_some_and(|b| leaf(&o.path).ends_with(b));
        if !own {
            all.push((b.clone(), false));
        }
    }
    all
}

type Buttons = Rc<RefCell<Vec<El>>>;

/// What the dialog has and does.
#[derive(Clone)]
struct Work {
    app: App,
    project: Option<String>,
    all: Signal<Option<Vec<OrphanWorktree>>>,
    busy: Signal<HashSet<String>>,
    error: Signal<String>,
    /// Where the keyboard goes once a removal took its row away: that row's place, or none for Done.
    next: Rc<Cell<Option<Option<usize>>>>,
    there: Rc<dyn Fn() -> bool>,
}
impl Work {
    fn load(&self) {
        let me = self.clone();
        self.app.list_orphan_worktrees().then(move |all| {
            if !(me.there)() {
                return;
            }
            let failed = all.as_ref().err().cloned();
            me.all.set(Some(all.unwrap_or_default().into_iter().filter(|o| me.project.is_none() || o.project_id == me.project).collect()));
            if let Some(e) = failed {
                me.error.set(e);
            }
        });
    }
    fn remove(&self, targets: Vec<OrphanWorktree>, force: bool) {
        self.error.set(String::new());
        let first = targets.first().map(|t| t.path.clone());
        let at = self.all.with(|a| a.as_ref().and_then(|a| a.iter().position(|o| Some(&o.path) == first.as_ref())));
        self.next.set(Some(at.filter(|_| targets.len() == 1)));
        self.busy.update(|b| b.extend(targets.iter().map(|t| t.path.clone())));
        self.go_on(targets.into(), vec![], vec![], force);
    }
    /// One after the other, as git locks the repository.
    fn go_on(&self, mut left: std::collections::VecDeque<OrphanWorktree>, mut done: Vec<String>, mut failed: Vec<String>, force: bool) {
        let Some(o) = left.pop_front() else {
            self.busy.update(|b| b.retain(|p| !done.contains(p)));
            if !failed.is_empty() {
                self.error.set(failed.join("\n"));
            }
            // The list may have moved on, with a chat started in one, say.
            return self.load();
        };
        let me = self.clone();
        self.app.remove_orphan_worktree(&o.path, force).then(move |r| {
            if !(me.there)() {
                return;
            }
            match r {
                Ok(()) => me.all.update(|a| if let Some(a) = a { a.retain(|x| x.path != o.path) }),
                Err(e) => failed.push(format!("{}: {e}", leaf(&o.path))),
            }
            done.push(o.path);
            me.go_on(left, done, failed, force);
        });
    }
    fn ask(&self, o: OrphanWorktree) {
        let Some(loss) = orphan_losses(&o) else { return self.remove(vec![o], false) };
        let (me, closed) = (self.clone(), self.app.counted());
        let path = self.app.home_dir.with(|h| shorten_path(&o.path, h));
        ConfirmDialog::new(format!("Remove {}?", leaf(&o.path)), loss, "Remove anyway", move || me.remove(vec![o.clone()], true)).list([path]).danger().on_close(closed).open();
    }
}

/// Of one project, or all of them.
pub fn worktrees(app: App, project: Option<String>, done: impl Fn() + 'static) -> Overlay {
    let name = project.as_ref().and_then(|id| app.projects.with(|p| p.iter().find(|p| p.id == *id).map(|p| p.name.clone())));
    let title = name.map_or("Unused worktrees".to_string(), |n| format!("Unused worktrees in {n}"));
    Dialog::new(title.clone()).width(560.0).bare().on_close(done).open(move |close| {
        let w = Work { app, project, all: signal(None), busy: signal(HashSet::new()), error: signal(String::new()), next: Rc::default(), there: Rc::new(here()) };
        w.load();
        let (buttons, done): (Buttons, _) = (Rc::default(), Button::new("Done").variant(Variant::Primary).on_click(close.act()).el());

        // The row's button went with it, and the keyboard is to stay in the dialog.
        let (next, all, kept) = (w.next.clone(), w.all, buttons.clone());
        effect(move || {
            all.with(|_| ());
            let buttons = kept.clone();
            if let Some(at) = next.take() {
                after(std::time::Duration::ZERO, move || {
                    let b = buttons.borrow();
                    _ = at.and_then(|i| b.get(i).or(b.last())).copied().unwrap_or(done).focus();
                });
            }
        });
        let state = memo(move || all.with(|a| a.as_ref().map(|a| a.is_empty())));
        let me = w.clone();
        let middle = col().shrink(1.0).min_h(0.0).swap(state, move |s: Option<bool>| match s {
            None => inset(loading()),
            Some(true) => inset(col().pad(0.0, 8.0).child(words("No unused worktrees.", Type::UI).color(|| tokens().muted))),
            Some(false) => {
                let (me, buttons) = (me.clone(), buttons.clone());
                let list = col().role(Role::List).dynamic(move || {
                    buttons.borrow_mut().clear();
                    me.all.get().unwrap_or_default().into_iter().map(|o| one(&me, o, &buttons)).collect()
                });
                part_high(scrolling(list, 12.0, 0.0, 0.0).0, 0.46, f32::MAX)
            }
        });
        let error = w.error;
        let clean = {
            let w = w.clone();
            move || w.all.with(|a| a.iter().flatten().filter(|o| orphan_losses(o).is_none()).cloned().collect::<Vec<_>>())
        };
        let many = memo({
            let clean = clean.clone();
            move || clean().len()
        });
        let busy = w.busy;
        let more = row().shrink(0.0).child_if(memo(move || many.get() > 1), move || {
            let (w, clean) = (w.clone(), clean.clone());
            row().pad_each(0.0, 0.0, 8.0, 0.0).child(Button::new(move || format!("Remove {} without work", many.get())).disabled(move || !busy.with(HashSet::is_empty)).on_click(move || w.remove(untrack(&clean), false)).el())
        });
        col().shrink(1.0).min_h(0.0).gap(12.0).pad(0.0, 20.0).children([
            inset(dialog_head(title, Some(icons::FOLDER_GIT2), [], signal(true), close.act())),
            inset(note("Removing a worktree deletes its folder and its klein/ branch.")),
            col().shrink(1.0).min_h(0.0).child(middle).child(col().shrink(0.0).child_if(memo(move || !error.with(String::is_empty)), move || inset(col().pad_each(0.0, 12.0, 0.0, 0.0).child(dialog_error(error))))),
            inset(dialog_actions([row().children([more, done])])),
        ])
    })
}

fn one(w: &Work, o: OrphanWorktree, buttons: &Buttons) -> El {
    let (me, path) = (w.clone(), o.path.clone());
    let working = memo(move || me.busy.with(|b| b.contains(&path)));
    let button = row().shrink(0.0);
    let (me, mine, asked) = (w.clone(), Rc::new(Cell::new(None)), o.clone());
    buttons.borrow_mut().push(button);
    let m = mine.clone();
    button.swap(working, move |on: bool| {
        let (me, o) = (me.clone(), asked.clone());
        let b = Button::new("Remove").size(Size::Sm).variant(Variant::Row).name(format!("Remove {}", leaf(&o.path))).disabled(on).on_click(move || me.ask(o.clone()));
        let b = if on { b.lead(|ink| spinner(12.0).color(ink)) } else { b }.el();
        m.set(Some(b));
        b
    });
    if let Some(b) = mine.get() {
        *buttons.borrow_mut().last_mut().unwrap() = b;
    }
    let long = w.app.home_dir.with(|h| shorten_path(&o.path, h));
    list_row([row_icon(icons::FOLDER_GIT2, 14.0), row_text(row_label(leaf(&o.path)).title(long), Some(row_facts(about(w.app, &o, w.project.is_none()), 10.0))), button])
}
