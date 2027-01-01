//! Settings, Archived chats: the one place that lists what was archived, and the only one that deletes a chat.

use crate::ui::*;
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, size, tokens, words};
use klein_model::{shared::{ipc::NO_PROJECT, put_away::archived_under}, state::format_age_ago, time};
use klein_wire::ChatSummary;
use std::{collections::{HashMap, HashSet}, sync::Arc};

const PAGE: usize = 50;
const WEEK: f64 = 7.0 * 86_400_000.0;

fn when_archived(c: &ChatSummary) -> f64 {
    c.archived_at.unwrap_or(c.updated_at)
}

/// A chat with the name of its project, and how many subthreads are away with it.
#[derive(Clone, PartialEq)]
struct Away {
    chat: ChatSummary,
    project: String,
    under: usize,
}

pub fn page(app: App) -> El {
    let all = memo(move || app.chats.with(|chats| {
        let away: Vec<ChatSummary> = chats.iter().filter(|c| c.archived == Some(true)).cloned().collect();
        let mut under: HashMap<&str, usize> = HashMap::new();
        let mut own: Vec<&ChatSummary> = vec![];
        for c in &away {
            let parent = archived_under(&away, c);
            if parent.id == c.id { own.push(c) } else { *under.entry(&parent.id).or_default() += 1 }
        }
        own.sort_by(|a, b| when_archived(b).total_cmp(&when_archived(a)));
        let project = |c: &ChatSummary| if c.project_id == NO_PROJECT { "No project".into() } else { app.project_look(&c.project_id).map_or(String::new(), |look| look.0) };
        Arc::new(own.into_iter().map(|c| Away { chat: c.clone(), project: project(c), under: under.get(c.id.as_str()).copied().unwrap_or(0) }).collect::<Vec<_>>())
    }));
    // As one is opened Settings closes, and the list keeps its rows while it goes: Hayai hangs when one leaves a list
    // in what is closing (ui/mod.rs, layer_node).
    let kept = signal(all.peek());
    effect(move || {
        let now = all.get();
        if app.settings_open.get() {
            kept.set(now);
        }
    });
    let all = kept;
    let none = memo(move || all.with(|a| a.is_empty()));
    col().swap(none, move |none| if none { note("Nothing archived. An archived chat waits here until you restore or delete it.") } else { list(app, all) })
}

fn list(app: App, all: Signal<Arc<Vec<Away>>>) -> El {
    let (query, limit, picked) = (signal(String::new()), signal(PAGE), signal(HashSet::<String>::new()));
    let found = memo(move || {
        let words = query.with(|q| q.to_lowercase().split_whitespace().map(String::from).collect::<Vec<_>>());
        all.with(|all| Arc::new(all.iter().filter(|a| {
            let text = format!("{} {}", a.chat.title, a.project).to_lowercase();
            words.iter().all(|w| text.contains(w.as_str()))
        }).cloned().collect::<Vec<_>>()))
    });
    // Only what the search shows is acted on, never one picked and since filtered away.
    let chosen = memo(move || picked.with(|p| found.with(|f| f.iter().filter(|a| p.contains(&a.chat.id)).map(|a| a.chat.id.clone()).collect::<Vec<_>>())));
    let many = memo(move || chosen.with(Vec::len));
    let whole = memo(move || found.with(|f| f.len()));

    let (search, _) = search_field(TextField::new(query).label("Search archived chats").on_change(move |_| limit.set(PAGE)), "Search archived chats", []);
    let results = col().gap(12.0).children([bar(app, found, picked, chosen, many, whole), rows(app, found, limit, picked),
        when(move || whole.get() > limit.get(), move || row().child(Button::new(move || format!("Show {} more", PAGE.min(whole.get().saturating_sub(limit.get())))).variant(Variant::Link).size(Size::Sm).on_click(move || limit.update(|l| *l += PAGE)).el()))]);
    let empty = memo(move || whole.get() == 0);
    results.visible(move || !empty.get());
    col().gap(12.0).children([search, when(move || empty.get(), || note("No archived chats match.").role(Role::Status)), results])
}

fn bar(app: App, found: Signal<Arc<Vec<Away>>>, picked: Signal<HashSet<String>>, chosen: Signal<Vec<String>>, many: Signal<usize>, whole: Signal<usize>) -> El {
    let label = move || if many.get() > 0 { format!("{} selected", many.get()) } else { format!("Select all {}", whole.get()) };
    let tick = move || if many.get() == 0 { Tick::Off } else if many.get() == whole.get() { Tick::On } else { Tick::Some };
    let change = move || picked.set(if many.peek() == whole.peek() { HashSet::new() } else { found.with(|f| f.iter().map(|a| a.chat.id.clone()).collect()) });
    let text = words(label, Type::UI.line(20.0)).color(|| tokens().foreground);
    text.on_click(change);
    let both = when(move || many.get() > 0, move || row().align(Align::Center).gap(8.0).children([
        Button::new("Restore").size(Size::Sm).on_click(move || app.restore_chats(&chosen.peek())).el(),
        Button::new("Delete permanently\u{2026}").size(Size::Sm).variant(Variant::DangerGhost).on_click(move || app.delete_chats(&chosen.peek())).el(),
    ]));
    row().wrap().align(Align::Center).gap_xy(8.0, 4.0).min_h(28.0).children([row().align(Align::Center).gap(12.0).children([checkbox(tick, false, move |_| change()).labelled_by(text), text]), both])
}

fn rows(app: App, found: Signal<Arc<Vec<Away>>>, limit: Signal<usize>, picked: Signal<HashSet<String>>) -> El {
    let shown = memo(move || found.with(|f| f.iter().take(limit.get()).cloned().collect::<Vec<_>>()));
    // The rows reach 8 past the column, so that their words line up with the rest.
    let e = col().role(Role::List).label("Archived chats");
    e.each(shown, |a| a.chat.id.clone(), move |a| line(app, a, picked));
    bleed(e)
}
/// As wide as the column and 8 more at both sides.
pub fn bleed(e: El) -> El {
    let (around, inner) = (col(), e.measured());
    effect(move || _ = around.h(inner.get().1));
    around.child(e.pin(Some(-8.0), Some(0.0), Some(-8.0), None))
}

fn line(app: App, a: Signal<Away>, picked: Signal<HashSet<String>>) -> El {
    let (id, title) = (a.peek().chat.id, memo(move || a.with(|a| a.chat.title.clone())));
    let meta = move || a.with(|a| {
        let at = when_archived(&a.chat);
        let ago = app.now.get().max(at) - at;
        let when = if ago < WEEK { format_age_ago(ago) } else { time::date(&time::local(at)) };
        let under = if a.under > 0 { count(a.under as f64, "subthread", "subthreads") } else { String::new() };
        [a.project.clone(), under, when].into_iter().filter(|s| !s.is_empty()).collect::<Vec<_>>().join(", ")
    });
    let (mine, toggled) = (id.clone(), id.clone());
    let pick = checkbox(move || if picked.with(|p| p.contains(&mine)) { Tick::On } else { Tick::Off }, false, move |_| picked.update(|p| if !p.remove(&toggled) { p.insert(toggled.clone()); }))
        .label(move || format!("Select \u{201c}{}\u{201d}", title.get()));
    let open = item_button(Kind::Inline, false, move || {
        // Settings goes first, as its rows go with the chat.
        let chat = a.peek().chat.clone();
        app.close_settings();
        app.open_chat(&chat);
    }, |_| vec![col().grow().min_w(0.0).children([
        words(title, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground).one_line(),
        words(meta, Type::new(size::TEXT_META, 18.0)).color(|| tokens().muted).one_line().title(move || a.with(|a| time::date_and_clock(&time::local(when_archived(&a.chat))))),
    ])]);
    open.grow().min_w(0.0).pad(8.0, 2.0);
    let (back, gone) = (id.clone(), id);
    let e = row().align(Align::Center).gap(4.0).min_h(48.0).pad_each(8.0, 4.0, 4.0, 4.0).radius(size::ITEM_RADIUS).role(Role::ListItem).children([
        pick, titled(open, "Open and restore"),
        Button::new("Restore").size(Size::Sm).variant(Variant::Ghost).name(move || format!("Restore \u{201c}{}\u{201d}", title.get())).on_click(move || app.restore_chats(std::slice::from_ref(&back))).el(),
        Button::new("Delete\u{2026}").size(Size::Sm).variant(Variant::Ghost).name(move || format!("Delete \u{201c}{}\u{201d} permanently", title.get())).on_click(move || app.delete_chats(std::slice::from_ref(&gone))).el(),
    ]);
    let over = e.hovered();
    e.bg(move || if over.get() { tokens().hover } else { Color::CLEAR })
}
