//! The composer, its docks and menus, and the start of a new chat.
//!
//! [`composer`] stands at the foot of a chat's page and [`start`] is a new chat's whole page. Both make one `Ctx`
//! (state.rs), which holds what the chat is at, what is typed and what is open; the other modules draw it.

use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::surface::{Frost, Surfaces};
use klein_look::{icon, *};
use klein_model::state::on_start_page;
use std::rc::Rc;


mod actions;
mod around;
mod checklist;
mod context_stack;
mod controls;
mod dock;
mod errors;
mod field;
mod line;
mod passage;
mod queue;
mod stash;
mod state;
mod suggest;
mod tray;
mod vim;

pub use around::{Around, Edge, Quote, Steps};
pub use errors::{install_command, sign_in_steps};
pub use line::start_line;
use state::*;

/// Narrower than this the box groups its controls: the reasoning joins the model, and Queue is an icon.
const COMPACT: f32 = 400.0;
/// Narrower than this the permission is only its icon, so the model keeps the room it needs.
const NAMED_MODE: f32 = 600.0;

/// The ground of the box, and of the tab behind it.
fn ground() -> Color {
    let (t, x) = (tokens(), tokens().exact);
    if t.solid { return t.card }
    if t.dark { x.foreground.mix(0.06, x.shade).fade(0.9).into() } else { rgb(0xffffff).a(0.9) }
}
/// Whether there is a picture behind the window.
pub(crate) fn over_picture(app: App) -> bool {
    app.settings.with(|s| klein_app::presets::backdrop_active(&s.backdrop))
}
/// The ground of the tab on the box, and over a picture also of the stash's.
pub(crate) fn tab_ground(app: App) -> Color {
    if over_picture(app) { return tokens().exact.popover.fade(0.88).into() }
    lone_tab_ground()
}
/// Where there is no picture.
fn lone_tab_ground() -> Color {
    let (t, x) = (tokens(), tokens().exact);
    if t.dark { x.foreground.mix(0.02, x.shade).fade(0.9).into() } else { x.foreground.mix(0.035, x.background).into() }
}

fn pearl(c: Ctx) -> El {
    let blocked = memo(move || if c.dragging.get() == Dragging::Blocked { c.block_reason() } else { None });
    let drags = memo(move || c.dragging.get() != Dragging::No);
    let ring = move || match c.dragging.get() {
        Dragging::No => Color::CLEAR,
        Dragging::Yes => tokens().accent,
        Dragging::Blocked => tokens().danger,
    };
    let editor = row().min_w(0.0).child(field::field(c));
    editor.opacity(move || if drags.get() { 0.0 } else { 1.0 });
    let high = window_size(this_window());
    effect(move || {
        let low = high.get().1 < 480.0;
        // The field itself is 4 larger on each side than its text.
        let right = if !c.vim_on.get() { 12.0 } else if c.compact.get() { 48.0 } else { 72.0 };
        editor.pad_each(12.0, if low { 6.0 } else { 10.0 }, right, if low { 0.0 } else { 4.0 });
    });
    let label = move || row().center().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).click_through().child(
        words(move || match blocked.get() {
            Some(why) => format!("Can't attach here. {why}"),
            None => "Drop to attach".into(),
        }, Type::new(size::TEXT_UI, 20.0)).color(move || if blocked.with(Option::is_some) { tokens().muted } else { tokens().foreground }),
    );
    let editor = col().child(editor).child_if(drags, label).child_if(c.vim_on, move || {
        let name = c.vim_label;
        let says = move || format!("Vim: {} mode", name.get());
        row().h(20.0).pin(None, Some(15.0), Some(10.0), None).radius(size::RADIUS_SM)
            .pad(6.0, 0.0).align(Align::Center)
            .bg(move || if c.insert_mode.get() { Color::CLEAR } else { tokens().selected })
            .child(words(move || if c.compact.get() { name.get().chars().take(3).collect() } else { name.get() }, Type::new(size::TEXT_META, 20.0)).color(move || if c.insert_mode.get() { tokens().muted } else { tokens().foreground }))
            .role(Role::Image).label(says).title(says)
    });
    let line = row().align(Align::Center).min_h(40.0).pad_each(10.0, 0.0, 10.0, 10.0)
        .child(row().align(Align::Center).grow().min_w(0.0).child(row().shrink(0.0).pad_each(0.0, 0.0, 2.0, 0.0).child(controls::attach(c))).child(controls::model(c)))
        .child(row().align(Align::Center).min_w(0.0).shrink(0.0).child(controls::permission(c)).children(controls::sending(c)));
    effect(move || _ = line.gap(if c.compact.get() { 4.0 } else { 8.0 }));
    // A new chat's stands on the light behind the page, which it blurs; over a conversation the fade around it does.
    let e = if c.hero { col().frosted(Frost::blur(12.0), size::PEARL_RADIUS, |_| ground()) } else { col().radius(size::PEARL_RADIUS).bg(ground) };
    e.cast(|t| t.elevation_2)
        // The light on its upper edge.
        .child(col().h(1.0).pin(Some(12.0), Some(0.0), Some(12.0), None).click_through().bg(|| if tokens().dark { rgb(0xffffff).a(0.03) } else { Color::CLEAR }))
        .child(context_stack::context_stack(c)).child(errors::errors(c)).child(editor).child(line);
    e.child(col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).radius(size::PEARL_RADIUS).click_through().border(1.0, ring));
    let wide = e.measured();
    effect(move || {
        let w = wide.get().0;
        if w > 0.0 {
            c.compact.set(w < COMPACT);
            c.names_mode.set(w >= NAMED_MODE);
        }
    });
    c.pearl.set(Some(e));
    suggest::follow(c, if c.hero { e } else { editor });
    passage::follow(c);
    e
}

/// What stands on the box's top edge: a server out of reach, agents and commands still at work, the checklist, the queue and,
/// for a new chat, where it will run. Together they are one tab. `tabbed` says whether there is one.
fn docks(c: Ctx, around: &Rc<Around>, tabbed: Signal<bool>) -> El {
    let docked = around.docked.unwrap_or_else(|| signal(false));
    let mut all = vec![queue::connection(c)];
    if !c.hero {
        let (tasks, list) = (dock::Tasks::new(c.app, c.tab), checklist::List::new(c.app, c.tab));
        let around = around.clone();
        all.push(col().child_if(move || !docked.get(), move || dock::dock(tasks, around.clone())));
        all.push(col().child_if(move || !docked.get(), move || checklist::dock(list)));
    }
    all.extend(queue::queue(c));
    let parts = col().children(all.iter().copied());
    // A part that is empty now takes no room between the others either.
    let highs: Rc<[Signal<(f32, f32)>]> = all.iter().map(|e| e.measured()).collect();
    for (at, part) in all.into_iter().enumerate().skip(1) {
        let highs = highs.clone();
        let (own, before) = (highs[at], memo(move || highs[..at].iter().any(|h| h.get().1 > 4.5)));
        effect(move || {
            let gap = if before.get() && own.get().1 > 4.5 { 4.0 } else { 0.0 };
            part.pad_each(0.0, gap, 0.0, 0.0);
        });
    }
    let high = parts.measured();
    let some = memo(move || high.get().1 > 0.5);
    effect(move || tabbed.set(c.hero || some.get()));
    let window = window_size(this_window());
    // A clip uses one radius for all four corners. Paint the tab separately so its
    // bottom stays flush with the composer, even when the dock is clipped for height.
    let background = col().fill().click_through().radius_each(size::PEARL_RADIUS, size::PEARL_RADIUS, 0.0, 0.0)
        .bg(move || if some.get() { tab_ground(c.app) } else { Color::CLEAR });
    let line = col().min_h(0.0).clip().children([background, parts]);
    effect(move || {
        // In a low window they give way to the text.
        let tall = window.get().1;
        line.max_h(if !c.hero && tall < 480.0 { Len::Px((0.5 * tall - 90.0).clamp(40.0, 140.0)) } else { Len::Auto });
        line.pad(if some.get() { size::TAB_PAD } else { 0.0 }, if some.get() { size::TAB_PAD } else { 0.0 });
    });
    let tray = c.hero.then(|| {
        let e = col();
        // Hayai rounds all corners of glass alike, so the lower ones are cut off below the edge.
        let glass = col().pin(Some(0.0), Some(0.0), Some(0.0), Some(-size::PEARL_RADIUS));
        effect(move || {
            glass.radius(if some.get() { 0.0 } else { size::PEARL_RADIUS });
            glass.material(Frost { blur: 22.0, saturation: 1.4 }.material(if !tokens().dark && over_picture(c.app) { tokens().exact.popover.fade(0.82).into() } else { lone_tab_ground() }));
        });
        e.child(col().fill().clip().click_through().child(glass)).child(tray::tray(c))
    });
    col().pad(16.0, 0.0).child(line).children(tray)
}

/// The column everything stands in, and the keys that are the composer's wherever in it the keyboard is.
fn shell(c: Ctx, around: Around) -> El {
    on_glass_while(move || over_picture(c.app), move || shell_in(c, around))
}
fn shell_in(c: Ctx, around: Around) -> El {
    c.pane.set(around.pane);
    c.first.update(|k| *k = around.first.clone());
    c.thread_keys.update(|k| *k = around.keys.clone());
    let around = Rc::new(around);
    let tabbed = signal(c.hero);
    let docks = docks(c, &around, tabbed);
    let badge = stash::badge(c, tabbed);
    // Beside the stash the pet stands on the tab, or on the box where there is none.
    let pet = around.pet.as_ref().map(|pet| {
        let stashed = memo(move || c.stash.with(|s| !s.is_empty()));
        pet(Edge {
            beside: memo(move || if !stashed.get() { 0.0 } else if tabbed.get() { 96.0 } else { 80.0 }),
            down: memo(move || if stashed.get() && !c.hero { 28.0 } else { 0.0 }),
        })
    });
    let content = col().max_w(size::COLUMN + 2.0 * size::COLUMN_GUTTER).w(Len::Part(1.0));
    let window = window_size(this_window());
    effect(move || _ = content.pad_each(size::COLUMN_GUTTER, 0.0, size::COLUMN_GUTTER, if c.hero { 0.0 } else if window.get().1 < 480.0 { 10.0 } else { 20.0 }));
    if c.hero {
        // The box of a new chat stays where it is.
        content.child(col().child(badge.pin(Some(0.0), None, Some(0.0), Some(0.0))));
    } else {
        content.child(badge);
    }
    content.children(pet).child(docks).child(pearl(c));
    let outer = col().align(Align::Center).w(Len::Part(1.0)).on_key(move |k| k.down && c.drawer_press(k));
    if !c.hero {
        // What scrolls under it goes out of focus, more and more. The scrollbar stays as it is.
        let blurred = |blur: f32, from: f32| {
            let e = col().pin(Some(0.0), Some(from - 40.0), Some(size::SCROLLBAR), Some(0.0)).click_through().fade_edges(28.0, 0.0, 0.0, 0.0);
            effect(move || _ = e.material(Frost::blur(if tokens().solid { 0.0 } else { blur }).material(Color::CLEAR)));
            e
        };
        outer.child(blurred(1.5, 0.0)).child(blurred(9.0, 12.0));
    }
    // Beside a side panel a little room stays at the sides, as wide as a scrollbar.
    outer.child(if c.hero { content } else {
        // The blur goes on under the pinned context, which would show its end otherwise.
        let held = col().align(Align::Center).w(Len::Part(1.0)).child(content);
        let aside = around.aside;
        effect(move || _ = held.pad_each(size::SCROLLBAR, 0.0, size::SCROLLBAR + aside.map_or(0.0, Signal::get), 0.0));
        held
    });
    // Escape throws a recording away from wherever the keyboard is.
    outer.child_if(move || c.dictating(), move || col().shortcut("escape", move || c.app.cancel_dictation()));
    effect(move || if !c.can_dictate() && c.dictating() {
        untrack(|| c.app.cancel_dictation());
    });
    if let Some(height) = around.height {
        let high = outer.measured();
        effect(move || height.set(high.get().1));
    }
    if let Some(quote) = around.quote {
        quote.update(|q| *q = Some(Rc::new(move |text, note, focus| c.quote_passage(text, note, focus))));
        on_cleanup(move || quote.update(|q| *q = None));
    }
    c.shell.set(Some(outer));
    outer
}

/// Files dropped anywhere on the page are for its composer: the box is a small target.
fn drop_zone(c: Ctx, zone: El) -> El {
    // The page may outlive the composer, which goes when its chat ends.
    let alive = c.alive.peek();
    zone.on_event(move |e| match e {
        _ if !alive.get() => false,
        Event::DragOver(d) if d.files => {
            // Even a blocked drop is taken, so that it can say why nothing was attached.
            c.dragging.set(if untrack(|| c.block_reason()).is_some() { Dragging::Blocked } else { Dragging::Yes });
            true
        }
        Event::DragLeave => {
            c.dragging.set(Dragging::No);
            false
        }
        Event::Drop(files) => {
            c.dragging.set(Dragging::No);
            c.dropped(files);
            true
        }
        _ => false,
    })
}

/// The composer and what docks on it, for the foot of a chat's page.
pub fn composer(app: App, tab: &str) -> El {
    composer_in(app, tab, Around::default())
}
/// The same on a page that gives it more to do.
pub fn composer_in(app: App, tab: &str, around: Around) -> El {
    let Some(c) = Ctx::new(app, tab, false) else { return col() };
    let pane = around.pane;
    let shell = shell(c, around);
    match pane {
        Some(pane) => _ = drop_zone(c, pane),
        None => _ = drop_zone(c, shell),
    }
    shell
}
/// A chat's page with its composer floating at the foot. Files dropped anywhere on it are for the composer.
pub fn page(app: App, tab: &str, thread: El, around: Around) -> El {
    let Some(c) = Ctx::new(app, tab, false) else { return thread };
    drop_zone(c, col().fill().child(thread).child(shell(c, around).pin(Some(0.0), None, Some(0.0), Some(0.0))))
}

/// A new chat: the time of day, the composer, and nothing else until there is something to say.
pub fn start(app: App, tab: &str) -> El {
    start_in(app, tab, Around::default())
}
/// The same with what stands around it.
pub fn start_in(app: App, tab: &str, around: Around) -> El {
    let Some(c) = Ctx::new(app, tab, true) else { return col() };
    let window = window_size(this_window());
    let low = memo(move || window.get().1 <= 460.0);
    let hello = memo(move || klein_model::greeting::greeting(&klein_model::time::local(app.now.get())).to_owned());
    let hello = row().center().swap(low, move |low| {
        let ty = if low { Type::new(size::TEXT_TITLE, 24.0) } else { Type::new(size::TEXT_DISPLAY, 32.0) };
        words(hello, ty.weight(size::MEDIUM).tracking(-0.02)).color(|| tokens().foreground).text_align(0.5).role(Role::Heading)
    });
    let inner = col().child(hello).child(shell(c, around)).child(after_box(c));
    effect(move || {
        let (tall, low) = (window.get().1, low.get());
        inner.pad_each(0.0, if low { (0.24 * tall - 64.0).max(8.0) } else { (0.32 * tall - 64.0).max(32.0) }, 0.0, if low { 16.0 } else { 48.0 });
        hello.pad_each(0.0, 0.0, 0.0, if low { 12.0 } else { 32.0 });
    });
    let starting = memo(move || c.view.with(|v| v.starting));
    // Nothing on it can be used while the first message starts the chat.
    inner.semantics(move |_| ()).disabled(starting);
    let says = memo(move || if c.active.get() && starting.get() { starting_words(c) } else { String::new() });
    let told = row().h(0.0).clip().opacity(0.0).child(words(says, Type::META)).role(Role::Status).label(says).live(Say::Polite);
    let s = scroller(inner, Bar::PAGE);
    drop_zone(c, col().fill().child(told).child(s.el.grow()))
}

fn starting_words(c: Ctx) -> String {
    format!("Starting {}\u{2026}", c.view.with(|v| agent_label(v.provider.as_ref(), "the agent")))
}

#[derive(Clone, PartialEq)]
enum Word {
    Starting,
    Failed(String),
    InPlace(String),
    LeftBehind(usize),
}

/// What is said under the box: how to get an agent going, and how the start of the chat does.
fn after_box(c: Ctx) -> El {
    let app = c.app;
    let missing = memo(move || c.view.with(|v| v.provider.is_none() && v.agents.providers.is_some()));
    let word = memo(move || {
        let tab = c.tab.head.get();
        let here = tray::wants_worktree(app, &tab) && c.view.with(|v| !v.remote);
        if c.view.with(|v| v.starting) {
            Some(Word::Starting)
        } else if let Some(e) = tab.error.clone() {
            Some(Word::Failed(e))
        } else if let Some(why) = app.worktree_blocked().filter(|_| here) {
            Some(Word::InPlace(why.to_owned()))
        } else {
            let changed = app.git_info().map_or(0, |g| g.files.len());
            (here && changed > 0).then_some(Word::LeftBehind(changed))
        }
    });
    let some = memo(move || missing.get() || word.with(Option::is_some));
    col().align(Align::Center).child_if(some, move || {
        const UI: Type = Type::new(size::TEXT_UI, 20.0).body();
        let line = |mark: El, body: El| row().gap(8.0).pad(8.0, 0.0).child(col().shrink(0.0).pad_each(0.0, 3.0, 0.0, 0.0).child(mark)).child(body.grow().min_w(0.0)).selectable();
        let note = move |text: String| line(icon(icons::GIT_BRANCH, 14.0).color(|| tokens().muted), words(text, UI).color(|| tokens().muted));
        col().gap(16.0).max_w(size::COLUMN + 2.0 * size::COLUMN_GUTTER).w(Len::Part(1.0)).pad_each(32.0, 24.0, 32.0, 0.0)
            .child_if(missing, move || errors::agent_help(c))
            .child(errors::row_of(word, move |w| match w {
                Word::Starting => line(spinner(14.0), words(untrack(|| starting_words(c)), UI).color(|| tokens().muted)),
                Word::Failed(e) => errors::start_failed(c, e).role(Role::Alert),
                Word::InPlace(why) => note(format!("{why}. This chat runs in the folder itself.")),
                Word::LeftBehind(1) => note("1 uncommitted change stays behind: the worktree starts from the last commit.".into()),
                Word::LeftBehind(n) => note(format!("{n} uncommitted changes stay behind: the worktree starts from the last commit.")),
            }))
    })
}

/// The composer a tab needs: a new chat's page, or the one at the foot of `thread`.
pub fn for_tab(app: App, tab: &str, thread: El, around: Around) -> El {
    let new = untrack(|| app.tab_signals(tab)).is_some_and(|t| t.head.with(|t| on_start_page(t)));
    if new { start(app, tab) } else { page(app, tab, thread, around) }
}
