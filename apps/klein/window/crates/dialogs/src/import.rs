//! Brings chats from Claude Code and Codex into Klein. Each goes on in the same session of its agent, in the project of its folder.
//! Those Klein already has are opened from here instead.

use crate::common::*;
use hayai::*;
use klein_app::App;
use klein_kit::{Button, Dialog, Segment, Size, TextField, Tip, Variant, checkbox, dialog_actions, dialog_error, dialog_head, segmented, spinner};
use klein_look::{Type, Typed, icons, marks, size, tokens, words};
use klein_model::{shared::ipc::provider_label, state::{format_age_ago, shorten_path}, time};
use klein_wire::{ImportList, ImportProvider, ImportRequest, ImportableChat, ProviderId};
use std::{collections::{HashMap, HashSet}, rc::Rc};

/// Imported this many at a time, so that a long list shows how far it has got.
const BATCH: usize = 6;

pub fn watch(app: App) {
    follow(app, move || app.importing.get(), move || app.importing.set(None), move |folder, done| import(app, folder, move || done()));
}

fn key(c: &ImportableChat) -> String {
    format!("{}:{}", c.provider.as_str(), c.native_session_id)
}
fn agent(p: &ImportProvider) -> String {
    provider_label(&ProviderId::from(p.as_str())).to_string()
}

#[derive(Clone)]
struct Work {
    app: App,
    list: Signal<Option<ImportList>>,
    failure: Signal<Option<String>>,
    shown: Signal<Option<ImportProvider>>,
    query: Signal<String>,
    scope: Signal<Option<String>>,
    /// Chats Klein already has are only listed when asked for.
    held: Signal<bool>,
    picked: Signal<HashSet<String>>,
    progress: Signal<Option<(usize, usize)>>,
    closable: Signal<bool>,
    imported: Signal<Vec<String>>,
    errors: Signal<Vec<String>>,
    there: Rc<dyn Fn() -> bool>,
}

impl Work {
    fn all<R>(&self, f: impl Fn(&ImportableChat) -> Option<R>) -> Vec<R> {
        self.list.with(|l| l.iter().flat_map(|l| &l.chats).filter_map(f).collect())
    }
    fn in_scope(&self, c: &ImportableChat) -> bool {
        self.scope.with(|s| s.as_ref().is_none_or(|s| *s == c.cwd))
    }
    fn is_held(&self, c: &ImportableChat) -> bool {
        c.chat_id.as_ref().is_some_and(|id| !self.imported.with(|i| i.contains(id)))
    }
    /// One whose folder is gone has nowhere to go on in; it is only counted.
    fn listed(&self, c: &ImportableChat) -> bool {
        c.missing_folder != Some(true) && (self.held.get() || !self.is_held(c)) && self.in_scope(c)
    }
    fn visible(&self) -> Vec<ImportableChat> {
        let (needle, shown) = (self.query.with(|q| q.trim().to_lowercase()), self.shown.get());
        let has = |s: &str| s.to_lowercase().contains(&needle);
        self.all(|c| {
            let fits = self.listed(c) && shown.as_ref().is_none_or(|p| *p == c.provider)
                && (needle.is_empty() || has(&c.title) || c.preview.as_deref().is_some_and(has) || has(&c.cwd) || c.branch.as_deref().is_some_and(has));
            fits.then(|| c.clone())
        })
    }
    fn toggle(&self, k: &str) {
        if self.progress.with(Option::is_none) {
            self.picked.update(|p| if !p.remove(k) { _ = p.insert(k.to_string()) });
        }
    }
    fn run(&self, mut chosen: Vec<ImportableChat>, close: Rc<dyn Fn()>) {
        // Oldest first, so that they come into the list in the order they happened.
        chosen.sort_by(|a, b| a.updated_at.total_cmp(&b.updated_at));
        if chosen.is_empty() {
            return;
        }
        self.errors.set(vec![]);
        self.progress.set(Some((0, chosen.len())));
        self.go_on(Rc::new(chosen), 0, vec![], vec![], close);
    }
    fn go_on(&self, queue: Rc<Vec<ImportableChat>>, from: usize, mut done: Vec<String>, mut failed: Vec<String>, close: Rc<dyn Fn()>) {
        if from >= queue.len() {
            self.progress.set(None);
            self.picked.update(HashSet::clear);
            // One chat is what the user came for: it opens. Several stay listed, each a click away.
            if let ([only], true) = (&done[..], failed.is_empty()) {
                self.app.open_imported(only);
                return close();
            }
            return self.errors.set(failed);
        }
        let to = (from + BATCH).min(queue.len());
        let ask: Vec<_> = queue[from..to].iter().map(|c| ImportRequest { provider: c.provider.clone(), native_session_id: c.native_session_id.clone() }).collect();
        let me = self.clone();
        self.app.import_chats(&ask).then(move |r| {
            if !(me.there)() {
                return;
            }
            match r {
                Ok(r) => {
                    for miss in r.failed {
                        let title = queue[from..to].iter().find(|c| c.provider == miss.provider && c.native_session_id == miss.native_session_id).map(|c| c.title.clone());
                        failed.push(format!("{}: {}", title.unwrap_or(miss.native_session_id), miss.message));
                    }
                    // What came in is in Klein now: its row offers to open it.
                    let taken: HashMap<String, String> = r.chats.into_iter().map(|c| (format!("{}:{}", c.provider.as_str(), c.native_session_id), c.chat.id)).collect();
                    done.extend(taken.values().cloned());
                    me.imported.update(|i| i.extend(taken.values().cloned()));
                    me.list.update(|l| for c in l.iter_mut().flat_map(|l| &mut l.chats) {
                        if let Some(id) = taken.get(&key(c)) {
                            c.chat_id = Some(id.clone());
                        }
                    });
                }
                Err(e) => failed.extend(queue[from..to].iter().map(|c| format!("{}: {e}", c.title))),
            }
            me.progress.set(Some((to, queue.len())));
            me.go_on(queue, to, done, failed, close);
        });
    }
}

/// `folder`: opened from a project, so only its chats until more are asked for.
pub fn import(app: App, folder: Option<String>, done: impl Fn() + 'static) -> Overlay {
    let closable = signal(true);
    Dialog::new("Import chats").width(600.0).bare().closable(closable).on_close(done).open(move |close| {
        let w = Work {
            app, list: signal(None), failure: signal(None), shown: signal(None), query: signal(String::new()), scope: signal(folder), held: signal(false), picked: signal(HashSet::new()), progress: signal(None),
            closable, imported: signal(vec![]), errors: signal(vec![]), there: Rc::new(here()),
        };
        let (progress, list, failure) = (w.progress, w.list, w.failure);
        effect(move || w.closable.set(progress.with(Option::is_none)));
        let there = w.there.clone();
        app.list_importable_chats().then(move |r| if there() {
            match r {
                Ok(l) => list.set(Some(l)),
                Err(e) => {
                    failure.set(Some(e));
                    list.set(Some(ImportList::default()));
                }
            }
        });

        let me = w.clone();
        let visible = memo(move || me.visible());
        let (shown, query) = (w.shown, w.query);
        let me = w.clone();
        let counts = memo(move || {
            let all = me.all(|c| me.listed(c).then(|| c.provider.clone()));
            let of = |p: ImportProvider| all.iter().filter(|x| **x == p).count();
            (all.len(), of(ImportProvider::Claude), of(ImportProvider::Codex))
        });
        let agents = row().shrink(0.0).swap(counts, move |(all, claude, codex): (usize, usize, usize)| {
            let of = |p: ImportProvider, n| { let l = format!("{} {n}", agent(&p)); Segment::new(Some(p), l) };
            segmented([Segment::new(None, format!("All {all}")), of(ImportProvider::Claude, claude), of(ImportProvider::Codex, codex)], move || shown.get(), false, move |p| shown.set(p)).label("Agent")
        });
        let search = TextField::new(query).inline().label("Search chats to import").hint("Search").plain_hint().autofocus().el().h(32.0).grow().min_w(0.0);

        let scope = w.scope;
        let scoped = col().shrink(0.0).swap(scope, move |s: Option<String>| s.map_or_else(nothing, |s| {
            let path = app.home_dir.with(|h| shorten_path(&s, h));
            let quiet = Type::META.line(18.0);
            inset(row().align(Align::Center).justify(Justify::Between).gap(8.0).pad_each(0.0, 0.0, 0.0, 12.0).children([
                rich(move || Rich::new().text("In ").colored(&path, tokens().foreground)).typed(quiet).color(|| tokens().muted),
                Button::new("Show all folders").size(Size::Sm).variant(Variant::Link).on_click(move || scope.set(None)).el(),
            ]))
        }));

        let me = w.clone();
        let middle = memo(move || {
            if list.with(Option::is_none) {
                return Some(None);
            }
            if visible.with(|v| !v.is_empty()) {
                return None;
            }
            let nothing_at_all = list.with(|l| l.as_ref().is_some_and(|l| l.chats.is_empty() && l.errors.is_empty())) && failure.with(Option::is_none);
            Some(Some(if nothing_at_all { "No Claude Code or Codex chats on this computer." } else if me.query.with(|q| !q.trim().is_empty()) { "No chats match." } else if me.scope.with(Option::is_some) { "None from this folder." } else { "None here." }))
        });
        let me = w.clone();
        let act = Rc::new(close.act());
        let shut = act.clone();
        let middle = col().shrink(1.0).min_h(0.0).swap(middle, move |m: Option<Option<&'static str>>| {
            let quiet = |s: &str| words(s.to_string(), Type::UI).color(|| tokens().muted);
            match m {
                None => {
                    let (me, shut) = (me.clone(), shut.clone());
                    let rows = col().role(Role::List).label("Chats").each(visible, key, move |c| chat(&me, c, &shut));
                    part_high(scrolling(rows, 12.0, 0.0, 0.0).0, 0.46, f32::MAX)
                }
                Some(None) => inset(row().align(Align::Center).gap(8.0).pad(0.0, 8.0).role(Role::Status).children([spinner(14.0).color(|| tokens().muted), quiet("Reading your Claude Code and Codex chats\u{2026}")])),
                Some(Some(s)) => inset(col().pad(0.0, 8.0).role(Role::Status).child(quiet(s))),
            }
        });

        let small = Type::META.line(18.0);
        let line = move |s: String| words(s, small).color(|| tokens().muted);
        let me = w.clone();
        let held = memo(move || me.all(|c| (me.is_held(c) && c.missing_folder != Some(true) && me.in_scope(c)).then_some(())).len());
        let open = w.held;
        let held_line = col().shrink(0.0).child_if(memo(move || held.get() > 0), move || {
            let text = move || if held.get() == 1 { "1 is in Klein already.".to_string() } else { format!("{} are in Klein already.", held.get()) };
            inset(row().align(Align::Center).gap(3.0).pad_each(0.0, 12.0, 0.0, 0.0).children([
                words(text, small).color(|| tokens().muted),
                Button::new(move || if open.get() { "Hide".to_string() } else { "Show".into() }).size(Size::Sm).variant(Variant::Link).expanded(open).on_click(move || open.update(|o| *o = !*o)).el(),
            ]))
        });
        let me = w.clone();
        let gone = memo(move || me.all(|c| (c.missing_folder == Some(true) && me.in_scope(c)).then_some(())).len());
        let gone_line = col().shrink(0.0).swap(gone, move |n: usize| match n {
            0 => nothing(),
            _ => inset(col().pad_each(0.0, if untrack(|| held.get()) > 0 { 4.0 } else { 12.0 }, 0.0, 0.0).child(line(if n == 1 { "1 more chat ran in a folder that no longer exist, so it can't go on here.".into() } else { format!("{n} more chats ran in folders that no longer exist, so they can't go on here.") }))),
        });
        let errors = w.errors;
        let wrong = memo(move || {
            let mut all: Vec<String> = failure.get().into_iter().collect();
            list.with(|l| all.extend(l.iter().flat_map(|l| &l.errors).map(|e| e.message.clone())));
            all.extend(errors.get());
            all.join("\n")
        });
        let wrong_line = col().shrink(0.0).child_if(memo(move || wrong.with(|w| !w.is_empty())), move || inset(col().pad_each(0.0, 12.0, 0.0, 0.0).child(dialog_error(wrong).selectable())));

        let choices = memo(move || visible.with(|v| v.iter().filter(|c| c.chat_id.is_none()).map(key).collect::<Vec<_>>()));
        let picked = w.picked;
        let chosen = memo(move || choices.with(|c| picked.with(|p| c.iter().filter(|k| p.contains(*k)).count())));
        let imported = w.imported;
        #[derive(Clone, Copy, PartialEq, Eq, Hash)]
        enum Foot {
            Busy,
            Said,
            Choose,
            Empty,
        }
        let foot = memo(move || if progress.with(Option::is_some) { Foot::Busy } else if imported.with(|i| !i.is_empty()) { Foot::Said } else if choices.with(|c| c.len() > 1) { Foot::Choose } else { Foot::Empty });
        let quiet = move |s: String| words(s, small).color(|| tokens().muted);
        let hint = row().align(Align::Center).grow().min_w(0.0).live(Say::Polite).swap(foot, move |f: Foot| match f {
            Foot::Empty => nothing(),
            Foot::Busy => row().align(Align::Center).gap(3.0).children([
                spinner(12.0).color(|| tokens().muted),
                words(move || progress.get().map_or(String::new(), |(done, all)| format!("Importing {} of {all}\u{2026}", (done + 1).min(all))), small).color(|| tokens().muted),
            ]),
            Foot::Said => {
                let n = imported.with(Vec::len);
                quiet(format!("Imported {} to the project sidebar.", if n == 1 { "1 chat".into() } else { format!("{n} chats") }))
            }
            Foot::Choose => {
                let all = memo(move || chosen.get() == choices.with(Vec::len));
                Button::new(move || if all.get() { "Select none".to_string() } else { format!("Select all {}", choices.with(Vec::len)) }).size(Size::Sm).variant(Variant::Link)
                    .on_click(move || picked.set(if all.peek() { HashSet::new() } else { choices.peek().into_iter().collect() })).el()
            }
        });
        let (me, shut) = (w.clone(), act.clone());
        col().shrink(1.0).min_h(0.0).pad(0.0, 20.0).children([
            inset(dialog_head("Import chats", Some(icons::DOWNLOAD), [], closable, close.act())),
            inset(col().pad(0.0, 12.0).child(note("Resume local Claude Code and Codex sessions with their history."))),
            inset(row().align(Align::Center).gap(12.0).pad_each(0.0, 0.0, 0.0, 12.0).children([agents, filter_box(search, 6.0)])),
            scoped, middle, held_line, gone_line, wrong_line,
            inset(col().pad_each(0.0, 12.0, 0.0, 0.0).child(dialog_actions([
                hint,
                Button::new(move || if imported.with(Vec::is_empty) { "Cancel".to_string() } else { "Done".into() }).disabled(move || !closable.get()).on_click(close.act()).el(),
                Button::new(move || if chosen.get() > 1 { format!("Import {} chats", chosen.get()) } else { "Import".into() }).variant(Variant::Primary).disabled(move || chosen.get() == 0 || !closable.get())
                    .on_click(move || me.run(visible.with(|v| v.iter().filter(|c| c.chat_id.is_none() && picked.with(|p| p.contains(&key(c)))).cloned().collect()), shut.clone())).el(),
            ]))),
        ])
    })
}

fn chat(w: &Work, c: Signal<ImportableChat>, close: &Rc<impl Fn() + 'static>) -> El {
    let (me, close) = (w.clone(), close.clone());
    let first = c.peek();
    let (k, app, scope, progress) = (key(&first), w.app, w.scope, w.progress);
    let held = memo(move || c.with(|c| c.chat_id.is_some()));
    let (me2, k2, title) = (me.clone(), k.clone(), first.title.clone());
    let pick = row().size(16.0, 16.0).shrink(0.0).swap(held, move |held: bool| {
        if held {
            return nothing();
        }
        let (me, k, k3) = (me2.clone(), k2.clone(), k2.clone());
        let on = me.picked;
        checkbox(move || klein_kit::Tick::from(on.with(|p| p.contains(&k3))), move || progress.with(Option::is_some), move |_| me.toggle(&k)).label(format!("Import {title}"))
    });
    let label = words(first.title.clone(), Type::UI).color(move || if held.get() { tokens().muted } else { tokens().foreground }).one_line().title(first.preview.clone().unwrap_or_else(|| first.title.clone()));
    let about = move || {
        let c = c.get();
        let folder = scope.with(Option::is_none).then(|| app.home_dir.with(|h| shorten_path(&c.cwd, h)));
        let all: Vec<(String, bool)> = [folder, c.branch, Some(format_age_ago(app.now.get() - c.updated_at))].into_iter().flatten().filter(|s| !s.is_empty()).map(|s| (s, false)).collect();
        vec![row_facts(all, 8.0)]
    };
    let full = format!("{} \u{b7} {}", first.cwd, time::date_and_clock(&time::zoned(first.updated_at, &time::zone())));
    let brand = marks::provider_brand(first.provider.as_str()).and_then(|b| marks::brand_icon(b, 14.0)).unwrap_or_else(nothing).color(|| tokens().muted).shrink(0.0).role(Role::Image).label(agent(&first.provider));
    let open = row().shrink(0.0).child_if(held, move || {
        let close = close.clone();
        Button::new("Open").size(Size::Sm).name(format!("Open {}", c.with(|c| c.title.clone()))).on_click(move || if let Some(id) = c.with(|c| c.chat_id.clone()) {
            app.open_imported(&id);
            close();
        }).el()
    });
    let e = list_row([pick, brand, row_text(label, Some(row().dynamic(about).title(full))), open]).radius(size::ITEM_RADIUS);
    effect(move || _ = e.cursor(if held.get() { Cursor::Arrow } else { Cursor::Hand }));
    e.skip_tab().focus_ring(false).on_click(move || if !held.peek() { me.toggle(&k) })
}
