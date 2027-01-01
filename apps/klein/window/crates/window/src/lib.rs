//! The window: one ground, a list on the left, a column in the middle, and the side panel. No part of it draws a panel
//! around another part.
//!
//! Each part fills the room it is given here:
//!
//! * the list is as wide as `App::panes` says, and lies over the chat in a narrow window;
//! * a chat's pane is the thread over its whole height, up to behind the bar, with the composer over its foot while there is
//!   something to write to, and its side chat over both. `App::composer_room` says how much of it the composer covers, and `App::aside_room` what the pinned context takes from
//!   the right. A new chat's pane is `start`, below the bar;
//! * `side_panel` is the last column. It takes its own width, or lies over the chat;
//! * the rest lies over all of it.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_app::App;
use klein_composer::{Around, Edge};
use klein_kit::{Button, IconButton, Variant};
use klein_look::motion::{BASE, Curve, EASE, eased};
use klein_look::surface::{Surfaces, WALLPAPER};
use klein_look::{icons, size, tokens};
use klein_model::closed_tabs::PaneSnapshot;
use klein_model::composer_context::{item_references, reference_item};
use klein_model::pane_widths::EASE_MS;
use klein_model::state::on_start_page;
use klein_panel::SideHooks;
use klein_welcome::Perch;
use klein_wire::MenuCommand;

mod access;
mod context;
mod crash;
mod host;
mod keys;
mod margin;
mod microphone;
mod overlays;
mod resizer;
mod switcher;
mod toolbar;
mod wall;

use context::Context;

pub use host::{color, host};
pub use keys::keys_of;
pub use microphone::connect as connect_microphone;
pub use toolbar::download_text;

const THEME_KEY: &str = "klein:theme-tokens";

/// Everything in Klein's window.
pub fn root(app: App) -> El {
    klein_look::install();
    klein_kit::open_links_with(move |url| app.open_url(url));
    paint(app);
    let root = col().fill().bg(|| tokens().background);
    let size = root.measured();
    effect(move || {
        let (wide, high) = size.get();
        if wide > 0.0 && high > 0.0 {
            app.window_width.set(f64::from(wide));
        }
    });
    root.child(klein_look::watch_scale());
    root.child_if(app.booted, move || window(app, root));
    root.child_if(memo(move || !app.booted.get() && app.boot_error.with(Option::is_none)), || {
        col().role(Role::Status).label("Loading workspace…").size(1.0, 1.0).click_through()
    });
    root.child_if(memo(move || !app.booted.get() && app.boot_error.with(Option::is_some)), move || crash::boot_crash(app));
    root
}

/// The colour theme, and the desktop's own accent where the theme brings none.
fn paint(app: App) {
    // The program has painted in the mode of the computer before this, from what the service said.
    app.prefers_dark.set(klein_look::choice().dark);
    if let Some(kept) = app.keep.get(THEME_KEY) {
        klein_look::restore_theme(&kept);
    }
    let theme = memo(move || {
        let wanted = app.settings.with(|settings| settings.color_theme.clone());
        let themes: Vec<klein_look::Theme> = app.themes.with(|all| all.iter().filter_map(|theme| serde_json::from_value(serde_json::to_value(theme).ok()?).ok()).collect());
        klein_look::themes::find_theme(&themes, &wanted)
    });
    effect(move || {
        let dark = app.prefers_dark.get();
        // Not before the workspace is there: the theme of last time stands until then.
        if app.booted.get() {
            klein_look::apply_theme(&theme.get(), dark);
            match klein_look::kept_theme() {
                Some(kept) => app.keep.set(THEME_KEY, &kept),
                None => app.keep.remove(THEME_KEY),
            }
        }
    });
    effect(|| set_selection_color(tokens().exact.accent.fade(0.28).into()));
    effect(move || {
        let accent = app.desktop_accent().and_then(|accent| klein_look::themes::normalize_hex(&accent)).map(|accent| Color::from(klein_look::Lab::hex(u32::from_str_radix(&accent[1..], 16).unwrap_or_default())));
        klein_look::choose(|choice| choice.computer_accent = accent);
    });
}

/// A lamp far out of focus above the page, and its reflection below.
fn lamps() -> El {
    let lamp = |at: (f32, f32), far: (f32, f32), ink: fn() -> Color| {
        col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).bg(move || Fill::radial(at, far, &[(0.0, ink()), (1.0, ink().a(0.0))]))
    };
    col().fill().click_through().children([
        lamp((0.12, 1.28), (0.7, 0.7), || tokens().lamp_below),
        lamp((0.68, -0.34), (0.8, 0.9), || tokens().lamp),
    ])
}

fn window(app: App, root: El) -> El {
    let context = Context::new(app);
    let panes = memo(move || app.panes());
    let shown = memo(move || panes.get().chats_shown);
    let over = memo(move || panes.get().chats_over);
    let wall = memo(move || wall::has_wall(app));
    let draft = memo(move || app.active_tab.with(|tab| tab.as_ref().is_some_and(|tab| on_start_page(tab))));
    let body = col().fill();

    // ---- what lies under everything ----

    body.child(lamps());
    body.child_if(wall, move || klein_welcome::backdrop(app).pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)));
    body.child(klein_composer::start_line(move || draft.get() && !wall.get()));

    // ---- the columns ----

    // The list's edge glides only when it was told to; otherwise it follows the pointer or the window at once.
    let easing = signal(false);
    let ends = Rc::new(RefCell::new(None::<Timer>));
    let ease = move || {
        easing.set(true);
        if let Some(before) = ends.borrow_mut().replace(after(Duration::from_millis(EASE_MS as u64), move || easing.set(false))) {
            before.stop();
        }
    };
    let wide = memo(move || {
        let panes = panes.get();
        if panes.chats_over { 300.0_f32.min(app.window_width.get() as f32 * 0.88) } else { panes.layout.sidebar.width as f32 + size::LIST_MORE }
    });
    const SWIFT: Curve = Curve(0.2, 0.9, 0.3, 1.0);
    let glide = eased(move || wide.get(), EASE_MS as f32 / 1000.0, SWIFT);
    let width = memo(move || if easing.get() { glide.get() } else { wide.get() });

    // Lit only under the pointer, though it says that the list is open.
    let at_toggle = signal(false);
    let toggle = IconButton::new("Sidebar", icons::PANEL_LEFT).on(move || shown.get() && at_toggle.get())
        .tip(move || format!("{} sidebar  {}", if shown.get() { "Hide" } else { "Show" }, app.keys(&MenuCommand::ToggleHistory)))
        .on_click(move || app.toggle_sidebar()).el().expanded(shown);
    let over_toggle = toggle.hovered();
    effect(move || at_toggle.set(over_toggle.get()));

    let list = klein_list::sidebar(app);
    list.visible(shown).pin(Some(0.0), Some(0.0), None, Some(0.0)).w(width);
    list.child_if(memo(move || over.get()), || col().fill().click_through().bg(|| tokens().background).z(-1));
    list.shadows(move || if over.get() { klein_look::surface::stack(&tokens().elevation_4) } else { vec![] });
    effect(move || _ = list.z(if over.get() { 41 } else { 0 }));
    // Over the chat it is where the keyboard is, and Escape puts it away.
    list.on_key(move |key| {
        let goes = key.down && key.key == Key::Escape && over.peek() && !app.list_dragging.peek();
        if goes {
            app.toggle_sidebar();
            toggle.focus();
        }
        goes
    });
    effect(move || if over.get() {
        after(Duration::ZERO, move || klein_list::take_focus());
    });

    let place = row().fill();
    // A sheet of glass under the list, where there is a picture to see through it.
    place.child_if(memo(move || wall.get() && shown.get() && !over.get()), move || {
        let glass = col().fill().click_through();
        glass.frosted(WALLPAPER, 0.0, |_| wall::glass());
        col().pin(Some(0.0), Some(0.0), None, Some(0.0)).w(width).child(glass)
    });
    place.child(col().shrink(0.0).w(move || if shown.get() && !over.get() { width.get() } else { 0.0 }));

    let column = col().grow().min_w(0.0).shrink(1.0);
    column.child(toolbar::toolbar(app, context).z(20)).child(access::access(app).z(20));
    let main = col().grow().min_h(0.0).role(Role::Group).focusable().skip_tab().focus_ring(false);
    main.label(move || app.active_tab.with(|tab| match tab {
        Some(tab) if !on_start_page(tab) => tab.title.clone(),
        _ => "New chat".to_owned(),
    }));
    let high = main.placed();
    let top = column.placed();
    // How far the bar, and who else is here, reach down over a chat.
    let bar = memo(move || (high.get().y - top.get().y).max(0.0));
    let pointer = klein_welcome::pointer_in(root);
    // What looks for words in a chat lies over the context card, which is not the chat's.
    let finds = signal(Vec::new());
    main.each(move || app.panes_mounted(), |id| id.clone(), move |id| pane(app, id.peek(), bar, pointer, finds));
    main.child(context.card(main).z(10));
    main.each(finds, |(id, _)| id.clone(), |find| (find.peek().1.0)().pin(Some(0.0), Some(0.0), Some(0.0), None).z(12));
    column.child(main);
    place.child(column).child(klein_look::on_glass_while(move || wall.get(), move || klein_panel::side_panel(app)));
    body.child(place);

    // ---- what lies over the columns ----

    body.child_if(over, move || {
        col().fill().z(40).bg(|| tokens().overlay).on_event(move |event| {
            if let Event::Up(_) = event {
                app.toggle_sidebar();
            }
            matches!(event, Event::Down(_) | Event::Up(_) | Event::Move(_))
        }).semantics(|s| s.hidden = true)
    });
    body.child(list);
    body.child_if(memo(move || shown.get() && !over.get()), move || {
        resizer::resizer(app, ease.clone()).pin(Some(0.0), Some(0.0), None, Some(0.0)).offset(move || (width.get() - 4.0, 0.0)).z(5)
    });
    let skip = Button::new("Skip to workspace").variant(Variant::Primary).on_click(move || _ = main.focus()).el();
    let skipping = skip.focused();
    body.child(skip.pin(Some(12.0), Some(8.0), None, None).z(60).opacity(move || if skipping.get() { 1.0 } else { 0.0 }).no_pointer());
    // Last, and above the bar: where the window is dragged must not take its clicks.
    let left = memo(move || if app.platform.get() == "darwin" { 84.0 / zoom().get() } else { 14.0 });
    body.child(toggle.pin(Some(0.0), Some((size::BAR - 28.0) / 2.0), None, None).offset(move || (left.get(), 0.0)).z(42).title_zone(Zone::Content));

    overlays::lay(app, body);

    // ---- keys and the pointer ----

    keys::restore_zoom(app);
    keys::listen(app, root);
    let inside = root.hovered();
    effect(move || if !inside.get() { context.pointer_left() });
    root.on_event(move |event| {
        match event {
            Event::Move(at) => context.pointer((at.wx, at.wy), at.wy >= size::BAR),
            Event::Down(_) => context.pressed_elsewhere(),
            Event::Key(key) if key.down && key.key == Key::Escape => return context.escape(),
            _ => {}
        }
        false
    });
    title(app, root);
    body
}

/// Makes something of a chat's that lies elsewhere in the window.
#[derive(Clone)]
struct Make(Rc<dyn Fn() -> El>);
impl PartialEq for Make {
    fn eq(&self, other: &Make) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}
type Finds = Signal<Vec<(String, Make)>>;

/// A chat, or the page of a new one. It stays once it was opened, so going back finds it where it was.
fn pane(app: App, id: String, bar: Signal<f32>, pointer: Signal<Option<(f32, f32)>>, finds: Finds) -> El {
    let Some(own) = app.tab_signals(&id) else { return col() };
    let start = memo(move || own.head.with(|tab| on_start_page(tab)));
    let talked = memo(move || own.items.with(|items| !items.is_empty()));
    let active = {
        let id = id.clone();
        memo(move || app.active_tab_id.with(|active| active.as_ref() == Some(&id)))
    };
    let e = col();
    // Fades in as it comes to the front; one that was there from the start does not.
    let first = Cell::new(true);
    effect(move || {
        let on = active.get();
        if on && !first.replace(false) && !reduced_motion() {
            e.play(EASE.from(Motion::NONE.opacity(0.0), BASE));
        }
        first.set(false);
    });
    // Words that are said go up behind the bar; the page of a new chat, and a chat without any, begin under it.
    let rise = memo(move || if start.get() || !talked.get() { 0.0 } else { bar.get() });
    effect(move || _ = e.pin(Some(0.0), Some(-rise.get()), Some(0.0), Some(0.0)));
    let pet = move |hero: bool| -> Rc<dyn Fn(Edge) -> El> {
        Rc::new(move |edge| klein_welcome::composer_pet(app, own.head, own.tab, Perch { hero, active, beside: edge.beside, down: edge.down, pointer }))
    };
    e.visible(active).swap(start, move |start| {
        if start {
            return klein_composer::start_in(app, &id, Around { first: Some(Rc::new(move |key| keys::pressed(app, key))), pet: Some(pet(true)), ..Around::default() }).fill();
        }
        chat(app, &id, active, rise, pet(false), finds)
    })
}

/// A chat: its thread over all of it, the composer over the foot, and what floats over both.
fn chat(app: App, id: &str, active: Signal<bool>, rise: Signal<f32>, pet: Rc<dyn Fn(Edge) -> El>, finds: Finds) -> El {
    let quote = signal(None);
    // On a picture the quiet grey is one step stronger, in all that is here.
    let over_wall = move || wall::has_wall(app);
    let mut thread = None;
    let words = klein_look::on_glass_while(over_wall, || {
        thread = klein_thread::conversation(app, id, quote);
        thread.as_ref().map_or_else(col, |thread| thread.el)
    });
    let Some(thread) = thread else { return col().fill() };
    // The thread has read where it was left: now what was being written there is the chat's again.
    restore(app, id);
    let e = col().fill();
    if let Some(own) = app.tab_signals(id) {
        let stands = memo(move || over_wall() && own.items.with(|items| !items.is_empty()));
        e.child(col().fill().click_through().child_if(stands, move || wall::band(app)));
    }
    e.child(words.fill());
    finds.update(|all| all.push((id.to_owned(), Make(thread.find))));
    let own = id.to_owned();
    on_cleanup(move || finds.update(|all| all.retain(|one| one.0 != own)));
    let covers = signal(0.0);
    effect(move || if active.get() { app.composer_room.set(f64::from(covers.get())) });
    let first = {
        let id = id.to_owned();
        // The field would page with Ctrl+PageDown, which goes to another chat.
        Rc::new(move |key: &KeyEvent| klein_thread::answers_key(&id, key) || keys::pressed(app, key))
    };
    let (own, asked) = (id.to_owned(), id.to_owned());
    let (keys, show_agent, steps, agents) = (thread.keys, thread.show_agent, thread.steps, thread.agents);
    let drawn = steps.clone();
    e.child_if(klein_thread::composer_shown(app, id), move || {
        klein_composer::composer_in(app, &own, Around {
            pane: Some(e), first: Some(first.clone()), keys: Some(keys.clone()), show_agent: Some(show_agent.clone()), steps: Some(steps.clone()), agents: Some(agents.clone()),
            docked: Some(app.context_docked), aside: Some(memo(move || app.aside_room.get() as f32)), quote: Some(quote), height: Some(covers), pet: Some(pet.clone()),
        }).pin(Some(0.0), None, Some(0.0), Some(0.0)).z(5)
    });
    // Answers from a button of the composer, too, where the field does not hear the key.
    e.on_key(move |key| klein_thread::answers_key(&asked, key));
    let room = col().fill();
    effect(move || _ = room.pin(Some(0.0), Some(rise.get()), Some(0.0), Some(0.0)));
    let own = id.to_owned();
    let hooks = SideHooks { steps: drawn, quote: Rc::new(move |text| app.refer_to(&own, text)), prose: thread.prose };
    e.child(klein_look::on_glass_while(over_wall, move || {
        klein_panel::side_chat(app, id, room, hooks);
        room.z(6)
    }))
}

/// Brings back what was being written in a chat as it was closed, and has the app read it again when it closes.
fn restore(app: App, id: &str) {
    let view = app.tab_now(id).and_then(|tab| tab.reopened.clone());
    if let Some(view) = view {
        if let Some(draft) = view.draft.filter(|draft| !draft.is_empty() && app.draft_text(id).is_empty()) {
            app.keep_draft_text(id, &draft);
        }
        for item in view.context.unwrap_or_else(|| view.references.iter().flatten().map(reference_item).collect()) {
            app.add_draft_context(id, item);
        }
        app.clear_reopened(id);
    }
    let own = id.to_owned();
    app.register_pane(id, Some(Rc::new(move || {
        let context = app.tab_now(&own).and_then(|tab| tab.draft_context.clone()).unwrap_or_default();
        PaneSnapshot { draft: app.draft_text(&own), references: item_references(&context), context: Some(context), scroll: None }
    })));
    let own = id.to_owned();
    on_cleanup(move || app.register_pane(&own, None));
}

/// What the desktop's bars and switchers show for the window.
fn title(app: App, root: El) {
    let title = memo(move || app.title());
    effect(move || {
        let title = title.get();
        if let Some(window) = root.window() {
            request(Request::Title(window, title));
        }
    });
}
