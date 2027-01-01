//! The panel's frame: a strip of tabs, the launcher behind "+", a second tab stacked under the front one, filling the window,
//! and lying over the chat when the window is narrow.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use hayai::*;
use klein_app::presets::backdrop_active;
use klein_app::{App, PanelPlace, PanelStatus};
use klein_kit::{Act, At, Entry, Menu, MenuItem, Popover, Size, Tip};
use klein_look::icons::{self, Icon};
use klein_look::motion::{Appear, BASE, EASE, EASE_CSS, FAST, Moves, eased};
use klein_look::surface::{FROST, SHEET, Surfaces, WALLPAPER};
use klein_look::{Type, fade, size, tokens, words};
use klein_model::files_tree;
use klein_model::pane_widths::{CHAT_MIN, SIDEBAR_MIN, SIDE_PANEL_MIN};
use klein_model::panel_surfaces::{PanelAction, PanelState, SingletonKind, Surface};

use crate::files::glyph;
use crate::launcher::{Launcher, Place, launcher};
use crate::parts::*;
use crate::resizer::{Easing, resizer};

/// How much of a tab fades at an end of the strip where more wait.
const STRIP_FADE: f32 = 24.0;
const SPLIT: f64 = 0.55;
const DIVIDER: f32 = 5.0;

/// What the frame is filled with.
#[derive(Clone)]
pub struct Parts {
    pub launcher: Launcher,
    /// Whether this chat can show the tab now. One it can't is kept, but out of sight.
    pub available: Rc<dyn Fn(&Surface) -> bool>,
    /// What tells contents apart: the same tab of another folder is built anew.
    pub key: Rc<dyn Fn(&Surface) -> String>,
    /// A tab's content, and whether it is in front.
    pub render: Rc<dyn Fn(&Surface, bool) -> El>,
    /// More for the menu of a tab.
    pub menu: Rc<dyn Fn(&Surface) -> Vec<MenuItem>>,
}

pub fn surface_icon(surface: &Surface) -> Icon {
    match surface {
        Surface::One(SingletonKind::Review) => icons::GIT_COMPARE_ARROWS,
        Surface::One(SingletonKind::Run) => icons::SQUARE_TERMINAL,
        Surface::One(SingletonKind::Checklist) => icons::LIST_CHECKS,
        Surface::One(SingletonKind::Workflow) => icons::WORKFLOW,
        Surface::One(SingletonKind::Computer) => icons::MONITOR,
        Surface::One(SingletonKind::Document) => icons::BOOK_OPEN,
        Surface::One(SingletonKind::Files) => icons::FOLDER_TREE,
        Surface::Browser { .. } => icons::GLOBE2,
        Surface::File { path, .. } => glyph(path),
    }
}

/// What a tab is called: the Workflow tab by the sort of run it shows.
fn surface_label(app: App, surface: &Surface) -> String {
    let run = if *surface == Surface::One(SingletonKind::Workflow) { app.panel_status().workflow } else { None };
    run.map_or_else(|| files_tree::surface_label(surface), |run| run.0.to_owned())
}

/// What a tab is up to, shown after its name.
#[derive(Clone, Copy, PartialEq)]
enum Mark {
    None,
    Count(usize),
    Pulse(&'static str),
    Ring { done: usize, total: usize },
}
fn mark_of(surface: &Surface, status: PanelStatus) -> Mark {
    match surface {
        Surface::One(SingletonKind::Review) => match status.changes {
            Some(count) if count > 0 => Mark::Count(count),
            _ => Mark::None,
        },
        Surface::One(SingletonKind::Run) if status.running => Mark::Pulse("running"),
        Surface::One(SingletonKind::Workflow) if status.workflow.is_some_and(|run| run.1) => Mark::Pulse("running"),
        Surface::One(SingletonKind::Computer) if status.computer_live => Mark::Pulse("live"),
        Surface::One(SingletonKind::Checklist) if status.total > 0 => Mark::Ring { done: status.done, total: status.total },
        _ => Mark::None,
    }
}
fn mark(mark: Mark) -> Vec<El> {
    let apart = |mark: El| row().shrink(0.0).pad_each(6.0, 0.0, 0.0, 0.0).child(mark);
    match mark {
        Mark::None => vec![],
        Mark::Count(count) => {
            let said = if count > 99 { "99+".to_owned() } else { count.to_string() };
            vec![apart(words(said, Type::new(size::TEXT_META, 20.0)).color(muted).one_line())]
        }
        Mark::Pulse(said) => {
            let dot = col().size(5.0, 5.0).radius(2.5).bg(|| tokens().green).role(Role::Image).label(said);
            if !reduced_motion() {
                dot.breathe(1.8);
            }
            vec![apart(dot)]
        }
        Mark::Ring { done, total } => {
            let share = (done as f32 / total as f32 * 100.0).round() / 100.0;
            vec![apart(ring(share, done == total).role(Role::Image).label(format!("{done} of {total} done")))]
        }
    }
}

/// A ring that fills as steps get done, from the top and clockwise.
fn ring(share: f32, done: bool) -> El {
    /// Its stroke is seen from 2.75 to 5 from the middle.
    const RADIUS: f32 = 3.875;
    let arc = |share: f32| {
        let mut line = Path::new().move_to(5.0, 5.0 - RADIUS);
        let pieces = (share * 48.0).ceil().max(1.0) as u32;
        for piece in 1..=pieces {
            let (sin, cos) = (std::f32::consts::TAU * share * piece as f32 / pieces as f32).sin_cos();
            line = line.line_to(5.0 + RADIUS * sin, 5.0 - RADIUS * cos);
        }
        line
    };
    let ink = move || if done { tokens().green } else { foreground() };
    let whole = path(arc(1.0)).size(10.0, 10.0).stroked(Stroke::new(2.25), move || if done { tokens().green } else { tokens().pressed });
    let part = path(arc(share)).size(10.0, 10.0).stroked(Stroke::new(2.25), ink).pin(Some(0.0), Some(0.0), None, None);
    let e = col().size(10.0, 10.0).child(whole);
    if share > 0.0 { e.child(part) } else { e }
}

/// What the frame knows of itself.
#[derive(Clone)]
struct Frame {
    app: App,
    parts: Parts,
    panel: Signal<PanelState>,
    visible: Signal<Vec<Surface>>,
    front: Signal<Option<Surface>>,
    stacked: Signal<Option<Surface>>,
    tabs: Rc<RefCell<Vec<(String, El)>>>,
    /// The tab being dragged, where the pointer is, and before which tab it would go.
    dragging: Signal<Option<String>>,
    at: Signal<(f32, f32)>,
    drop: Signal<Option<usize>>,
    strip: El,
}

impl Frame {
    fn act(&self, action: PanelAction) {
        self.app.panel_action(&action, None);
    }
    fn tab(&self, id: &str) -> Option<El> {
        self.tabs.borrow().iter().find(|(own, _)| own == id).map(|(_, tab)| *tab)
    }
    /// Gives the keyboard to the tab in front, once it is there.
    fn focus_front(&self) {
        let own = self.clone();
        after(std::time::Duration::ZERO, move || {
            let front = own.front.with_peek(|front| front.as_ref().map(|front| front.id().to_owned()));
            if let Some(tab) = front.and_then(|id| own.tab(&id)) {
                tab.focus();
            }
        });
    }
    fn step(&self, by: isize) {
        let visible = self.visible.peek();
        if visible.is_empty() {
            return;
        }
        let front = self.front.peek();
        let index = visible.iter().position(|surface| Some(surface.id()) == front.as_ref().map(Surface::id));
        let count = visible.len() as isize;
        let next = (index.map_or(-1, |index| index as isize) + by + count).rem_euclid(count);
        self.act(PanelAction::Activate(visible[next as usize].id().to_owned()));
        self.focus_front();
    }

    fn menu(&self, surface: &Surface, at: (f32, f32), keyboard: bool) {
        let (panel, visible, front) = (self.panel.peek(), self.visible.peek(), self.front.peek());
        let id = surface.id().to_owned();
        let item = |label: &str, action: PanelAction| {
            let own = self.clone();
            MenuItem::new(label, move || own.act(action.clone()))
        };
        let mut items: Vec<MenuItem> = vec![];
        if panel.stacked.as_deref() == Some(&id) {
            items.push(item("Bring to front", PanelAction::Activate(id.clone())));
            items.push(item("Unstack", PanelAction::Stack(None)));
        } else if panel.active.as_deref() != Some(&id) {
            if let Some(front) = &front {
                let label = format!("Stack under {}", surface_label(self.app, front));
                items.push(item(&label, PanelAction::Stack(Some(id.clone()))).hint("or \u{2325}-click the tab"));
            }
        } else if visible.len() > 1 {
            items.push(item("Stack under the next tab", PanelAction::Stack(Some(id.clone()))));
        }
        if matches!(surface, Surface::File { kept: false, .. }) {
            items.push(item("Keep open", PanelAction::Keep(id.clone())));
        }
        items.extend((self.parts.menu)(surface));
        let index = visible.iter().position(|other| other.id() == id);
        let beside = [
            (index.and_then(|index| index.checked_sub(1)), "Move tab left"),
            (index.map(|index| index + 1), "Move tab right"),
        ];
        for (neighbour, label) in beside {
            let Some(neighbour) = neighbour.and_then(|at| visible.get(at)) else { continue };
            if let Some(to) = panel.surfaces.iter().position(|other| other.id() == neighbour.id()) {
                items.push(item(label, PanelAction::Move { id: id.clone(), to }));
            }
        }
        items.push(item("Close", PanelAction::CloseSurface(id.clone())).divided());
        if visible.len() > 1 {
            items.push(item("Close others", PanelAction::CloseOthers(id)));
        }
        Menu::new(At::Point(at.0, at.1), items.into_iter().map(Entry::from)).keyboard(keyboard).on_close(counted(self.app)).open();
    }

    /// Before which of the visible tabs something dropped here would go.
    fn place_at(&self, x: f32) -> usize {
        let visible = self.visible.peek();
        let before = visible.iter().position(|surface| {
            self.tab(surface.id()).is_some_and(|tab| {
                let bounds = tab.bounds();
                x < bounds.x + bounds.w / 2.0
            })
        });
        before.unwrap_or(visible.len())
    }
    fn drag(&self, id: &str, drag: &Drag) {
        let strip = self.strip.bounds();
        let inside = drag.at.0 >= strip.x && drag.at.0 <= strip.x + strip.w && drag.at.1 >= strip.y && drag.at.1 <= strip.y + strip.h;
        match drag.phase {
            Phase::Start | Phase::Move => {
                self.at.set(drag.at);
                self.dragging.set(Some(id.to_owned()));
                if inside {
                    self.drop.set(Some(self.place_at(drag.at.0)));
                }
            }
            Phase::End | Phase::Cancel => {
                let to = self.drop.peek().filter(|_| inside && drag.phase == Phase::End);
                if let Some(to) = to {
                    self.drop_before(id, to);
                }
                self.dragging.set(None);
                self.drop.set(None);
            }
        }
    }
    /// Places count the visible tabs; the panel may have more.
    fn drop_before(&self, id: &str, place: usize) {
        let all = self.panel.with_peek(|panel| panel.surfaces.clone());
        let index = |id: &str| all.iter().position(|surface| surface.id() == id);
        let before = self.visible.with_peek(|visible| visible.get(place).map(|surface| surface.id().to_owned()));
        let (Some(from), mut to) = (index(id), before.and_then(|id| index(&id)).unwrap_or(all.len())) else { return };
        if from < to {
            to -= 1;
        }
        self.act(PanelAction::Move { id: id.to_owned(), to });
    }

    fn tab_of(&self, item: Signal<(usize, Surface)>) -> El {
        let first = item.peek().1;
        let id = first.id().to_owned();
        let surface = memo(move || item.with(|(_, surface)| surface.clone()));
        let app = self.app;
        let label = memo(move || surface.with(|surface| surface_label(app, surface)));
        let is = |which: Signal<Option<Surface>>| {
            let id = id.clone();
            memo(move || which.with(|which| which.as_ref().map(Surface::id) == Some(id.as_str())))
        };
        let (front, stacked) = (is(self.front), is(self.stacked));
        let (own, own_id) = (self.clone(), id.clone());
        let alt = Rc::new(RefCell::new(None::<Rc<Cell<bool>>>));
        let held = alt.clone();
        let (e, feel) = bare(size::RADIUS_SM, -2.0, move || {
            let alt = held.borrow().as_ref().is_some_and(|held| held.get());
            own.act(if alt && !front.peek() {
                PanelAction::Stack((!stacked.peek()).then(|| own_id.clone()))
            } else {
                PanelAction::Activate(own_id.clone())
            });
        });
        *alt.borrow_mut() = Some(with_alt(e));
        let over = e.hovered();
        let tab = row();
        let near = tab.hovered();
        let ink = eased(
            move || {
                if front.get() || near.get() {
                    foreground()
                } else if stacked.get() {
                    secondary()
                } else {
                    muted()
                }
            },
            FAST,
            EASE,
        );
        let icon = row().shrink(0.0).child(klein_look::icon(surface_icon(&first), 14.0).color(ink)).child_if(stacked, || {
            // It lies on the corner of the icon.
            col().pin(None, None, Some(-5.0), Some(-4.0)).radius(2.0).bg(|| tokens().background)
                .child(klein_look::icon(icons::LAYERS, 12.0).color(|| tokens().computer_accent_text))
        });
        let preview = move || surface.with(|surface| matches!(surface, Surface::File { kept: false, .. }));
        let name = row().swap(memo(preview), move |preview| {
            let ty = if preview { ROW.italic() } else { ROW };
            words(label, ty).color(ink).one_line().max_w(148.0)
        });
        let app = self.app;
        let shown = memo(move || surface.with(|surface| mark_of(surface, app.panel_status())));
        e.h(28.0)
            .gap(7.0)
            .pad(8.0, 0.0)
            .align(Align::Center)
            .children([icon, name])
            .child(row().dynamic(move || mark(shown.get())).visible(move || shown.get() != Mark::None))
            .child_if(stacked, || {
                row().pad_each(6.0, 0.0, 0.0, 0.0).semantics(|s| s.hidden = true)
                    .child(words("below", Type::new(size::TEXT_META, 20.0)).color(muted).one_line())
            })
            .role(Role::Tab)
            .label(label)
            .describe(move || if stacked.get() { "Stacked below".to_owned() } else { String::new() })
            .selected(front)
            .title(move || if front.get() { label.get() } else { format!("{}  (\u{2325}-click to stack)", label.get()) });
        let own = self.clone();
        e.on_right_click(move |at| own.menu(&surface.peek(), (at.wx, at.wy), false));
        let (own, own_id) = (self.clone(), id.clone());
        e.on_double_click(move |_| {
            if matches!(surface.peek(), Surface::File { .. }) {
                own.act(PanelAction::Keep(own_id.clone()));
            }
        });
        let (own, own_id) = (self.clone(), id.clone());
        e.on_event(move |event| match event {
            // Only what is let go where it was pressed is a click.
            Event::Down(at) => at.button == PointerButton::Middle,
            Event::Up(at) if at.button == PointerButton::Middle => {
                if over.peek() {
                    own.act(PanelAction::CloseSurface(own_id.clone()));
                }
                true
            }
            Event::Key(key) if key.down && (key.key == Key::F(10) && key.mods.shift || is_menu_key(&key.key)) => {
                let bounds = e.bounds();
                own.menu(&surface.peek(), (bounds.x, bounds.y + bounds.h + 4.0), true);
                true
            }
            _ => false,
        });
        let (own, own_id) = (self.clone(), id.clone());
        e.on_drag(Axis::Both, move |drag| own.drag(&own_id, drag));

        let (own, own_id) = (self.clone(), id.clone());
        let closable = memo(move || front.get() && (near.get() || feel.key()));
        tab.h(28.0).shrink(0.0).child(e).child_if(closable, move || {
            // In the gap after the name, so that it covers no letters and nothing moves.
            let (own, own_id) = (own.clone(), own_id.clone());
            bare_icon(move || format!("Close {}", label.get()), "Close", icons::X, move || own.act(PanelAction::CloseSurface(own_id.clone())))
                .skip_tab()
                .size(20.0, 24.0)
                .pin(None, Some(2.0), Some(-10.0), None)
        });
        let (dragging, drop, own_id) = (self.dragging, self.drop, id.clone());
        let is_dragged = memo(move || dragging.with(|dragging| dragging.as_deref() == Some(own_id.as_str())));
        tab.opacity(move || if is_dragged.get() { 0.4 } else { 1.0 });
        tab.child_if(memo(move || drop.get() == Some(item.with(|(at, _)| *at)) && !is_dragged.get()), || {
            drop_line().pin(Some(-2.0), Some(5.0), None, None)
        });
        // Its cross reaches over the tab after it.
        effect(move || _ = tab.z(if front.get() { 1 } else { 0 }));
        self.tabs.borrow_mut().push((id.clone(), e));
        let tabs = self.tabs.clone();
        on_cleanup(move || tabs.borrow_mut().retain(|(_, tab)| *tab != e));
        tab
    }

    fn tab_strip(&self) -> El {
        let (own, strip, visible) = (self.clone(), self.strip, self.visible);
        strip.grow().h(Len::Part(1.0)).min_w(0.0).align(Align::Center).scroll_x().scrollbars(Bars::Never).focus_ring(false);
        strip.each(move || visible.get().into_iter().enumerate().collect::<Vec<_>>(), |(_, surface)| surface.id().to_owned(), {
            let own = own.clone();
            move |item| own.tab_of(item)
        });
        let (drop, dragging) = (self.drop, self.dragging);
        let last = memo(move || dragging.with(Option::is_some) && drop.get() == Some(visible.with(Vec::len)));
        strip.child_if(last, drop_line);
        // It fades in the first and the last tenth of the way, as far as there is more.
        let (at, size, all) = (strip.scrolled(), strip.measured(), strip.content_size());
        effect(move || {
            let way = all.get().0 - size.get().0;
            let (start, end) = if way > 0.5 {
                let part = (at.get().0 / way).clamp(0.0, 1.0);
                ((part * 10.0).min(1.0), ((1.0 - part) * 10.0).min(1.0))
            } else {
                (0.0, 0.0)
            };
            strip.fade_edges(0.0, STRIP_FADE * end, 0.0, STRIP_FADE * start);
        });
        // The tab in front is in view.
        let (front, tabs) = (self.front, self.tabs.clone());
        effect(move || {
            let Some(id) = front.with(|front| front.as_ref().map(|front| front.id().to_owned())) else { return };
            let tabs = tabs.clone();
            after(std::time::Duration::ZERO, move || {
                if let Some((_, tab)) = tabs.borrow().iter().find(|(own, _)| *own == id) {
                    tab.reveal();
                }
            });
        });
        effect(move || _ = strip.role(if visible.with(Vec::is_empty) { Role::Group } else { Role::TabList }));
        strip.label("Panel tabs").on_key(move |key| {
            if !key.down {
                return false;
            }
            let plain = !key.mods.alt && !key.mods.ctrl && !key.mods.meta;
            match key.key {
                Key::Left | Key::Right if plain => own.step(if key.key == Key::Right { 1 } else { -1 }),
                Key::Home | Key::End => {
                    let id = own.visible.with_peek(|visible| {
                        let to = if key.key == Key::Home { visible.first() } else { visible.last() };
                        to.map(|surface| surface.id().to_owned())
                    });
                    let Some(id) = id else { return false };
                    own.act(PanelAction::Activate(id));
                    own.focus_front();
                }
                Key::Delete | Key::Backspace => {
                    let Some(front) = own.front.peek() else { return false };
                    // The keyboard leaves it first: of an element that is gone, Hayai forgets that it was there by a key.
                    let visible = own.visible.peek();
                    let at = visible.iter().position(|surface| surface.id() == front.id()).unwrap_or(0);
                    let beside = visible.get(at + 1).or_else(|| visible.get(at.checked_sub(1)?));
                    if let Some(tab) = beside.and_then(|surface| own.tab(surface.id())) {
                        tab.focus();
                    }
                    own.act(PanelAction::CloseSurface(front.id().to_owned()));
                    own.focus_front();
                }
                _ => return false,
            }
            true
        })
    }

    /// The "+" and what it opens.
    fn adder(&self) -> El {
        let open = signal(None::<Overlay>);
        on_cleanup(move || {
            if let Some(shown) = open.peek() {
                shown.close();
            }
        });
        let here = Rc::new(Cell::new(None::<(El, Signal<bool>)>));
        let (own, button) = (self.clone(), here.clone());
        let toggle = move || {
            if let Some(shown) = open.peek() {
                return shown.close();
            }
            let Some((add, over)) = button.get() else { return };
            let bounds = add.bounds();
            let width = own.app.window_width.peek() as f32;
            let at = (bounds.x.min(width - 360.0).max(8.0), bounds.y + bounds.h + 6.0);
            let (closed, with, app) = (counted(own.app), own.parts.launcher.clone(), own.app);
            // A press on the button is not beside it: its click closes this.
            let shown = Popover::new(At::Point(at.0, at.1), move |_| at)
                .keeps(move || over.peek())
                .on_close(move || {
                    closed();
                    open.set(None);
                })
                .open(move |window| {
                    let close: Act = Rc::new(move || {
                        if let Some(shown) = open.peek() {
                            shown.close();
                        }
                    });
                    let e = col().cast(|t| t.popover_shadow).frosted(FROST, size::MENU_RADIUS, |t| t.glass);
                    let inner = launcher(app, &with, Place::Popover, Some(close)).come_into_focus(Appear::Pop, FAST);
                    effect(move || {
                        let (w, h) = window.get();
                        if h > 0.0 {
                            let high = (h * 0.7).min(420.0);
                            e.w((w - 16.0).min(320.0)).max_h(high);
                            inner.max_h(high);
                        }
                    });
                    e.child(inner).appear_sharp(Appear::Pop, FAST)
                });
            open.set(Some(shown));
        };
        let shown = memo(move || open.with(Option::is_some));
        let add = icon_button("Open in panel", icons::PLUS, 14.0).expanded(shown).on(shown).on_click(toggle).el();
        here.set(Some((add, add.hovered())));
        add
    }

    fn head(&self) -> El {
        let app = self.app;
        let big = memo(move || app.active_panel.with(|panel| panel.maximized));
        let fill = klein_kit::IconButton::painted(
            move || if big.get() { "Restore panel".to_owned() } else { "Fill the window".to_owned() },
            move |ink| {
                row().size(14.0, 14.0).swap(big, move |big| {
                    klein_look::icon(if big { icons::MINIMIZE2 } else { icons::MAXIMIZE2 }, 14.0).color(ink)
                })
            },
        )
        .size(Size::Md)
        .tip(move || if big.get() { "Restore  (Esc)".to_owned() } else { "Fill the window".to_owned() })
        .pressed(big)
        .on_click({
            let own = self.clone();
            move || own.act(PanelAction::Maximize(None))
        })
        .el();
        let close = icon_button("Close panel", icons::X, 14.0).on_click(move || app.close_panel()).el();
        let head = row().h(size::BAR).shrink(0.0).align(Align::Center).gap(4.0);
        // Alone in the window, it leaves room for the button that shows the chats.
        effect(move || {
            let left = if big.get() && !app.chats_shown() { after_toggle(app) } else { EDGE - 8.0 };
            head.pad_each(left, 0.0, 14.0, 0.0);
        });
        head.children([self.tab_strip(), self.adder(), fill, close])
    }

    fn body(&self) -> El {
        let body = col().grow().min_h(0.0);
        let (high, app, stacked) = (body.measured(), self.app, self.stacked);
        // Where the divider is held, before it is let go.
        let held = signal(None::<f64>);
        let split = memo(move || held.get().unwrap_or_else(|| app.active_panel.with(|panel| panel.split)));
        let (two, upper) = (memo(move || stacked.with(Option::is_some)), col().min_h(0.0).clip());
        effect(move || {
            if two.get() {
                let free = (high.get().1 - DIVIDER).max(0.0);
                upper.grow_by(0.0).h(free * split.get() as f32);
            } else {
                upper.h(Len::Auto).grow();
            }
        });
        let (parts, front) = (self.parts.clone(), self.front);
        let key = memo({
            let parts = parts.clone();
            move || front.with(|front| front.as_ref().map(|front| (parts.key)(front)))
        });
        upper
            .label(move || front.with(|front| front.as_ref().map_or("Open in panel".to_owned(), |front| surface_label(app, front))))
            .each(move || vec![key.get()], Clone::clone, move |key| match key.peek() {
                None => launcher(app, &parts.launcher, Place::Page, None),
                Some(_) => {
                    let surface = front.peek().expect("a key comes of a tab");
                    slot((parts.render)(&surface, true), app, in_column(app, &surface))
                }
            });
        effect(move || _ = upper.role(if front.with(Option::is_some) { Role::TabPanel } else { Role::Group }));
        let own = self.clone();
        body.child(upper).child_if(two, move || own.lower(body, held, split))
    }

    /// The divider, and the tab under it.
    fn lower(&self, body: El, held: Signal<Option<f64>>, split: Signal<f64>) -> El {
        let own = self.clone();
        let at = move |y: f32| {
            let bounds = body.bounds();
            f64::from((y - bounds.y) / bounds.h.max(1.0)).clamp(0.2, 0.8)
        };
        let divider = row().h(DIVIDER).shrink(0.0).center().cursor(Cursor::ResizeV).pad_each(0.0, 1.0, 0.0, 0.0);
        let (over, key) = (divider.hovered(), divider.focused_by_key());
        let lit = move || over.get() || key.get();
        let grip = col().h(3.0).radius(2.0).click_through().w(eased(move || if lit() { 44.0 } else { 28.0 }, BASE, EASE)).bg(eased(
            move || {
                if key.get() {
                    tokens().accent
                } else if over.get() {
                    fade(foreground(), 0.32)
                } else {
                    Color::CLEAR
                }
            },
            FAST,
            EASE,
        ));
        let (steps, whole, done) = (own.clone(), own.clone(), own.clone());
        divider
            .child(col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), None).h(1.0).bg(|| tokens().hairline))
            .child(grip)
            .focusable()
            .focus_ring(false)
            .role(Role::Separator)
            .label("Resize stacked tabs")
            .number(move || ((split.get() * 100.0).round(), 20.0, 80.0))
            .on_double_click(move |_| whole.act(PanelAction::Split(SPLIT)))
            .on_key(move |event| {
                let now = steps.panel.with_peek(|panel| panel.split);
                let to = match event.key {
                    _ if !event.down => return false,
                    Key::Home => 0.2,
                    Key::End => 0.8,
                    Key::Up => now - 0.05,
                    Key::Down => now + 0.05,
                    _ => return false,
                };
                steps.act(PanelAction::Split(to));
                true
            })
            .on_drag(Axis::Y, move |drag| match drag.phase {
                Phase::Start | Phase::Move => held.set(Some(at(drag.at.1))),
                Phase::End => {
                    held.set(None);
                    done.act(PanelAction::Split(at(drag.at.1)));
                }
                Phase::Cancel => held.set(None),
            });
        let (parts, stacked) = (self.parts.clone(), self.stacked);
        let key = memo({
            let parts = parts.clone();
            move || stacked.with(|stacked| stacked.as_ref().map(|stacked| (parts.key)(stacked)))
        });
        let app = self.app;
        let label = memo(move || stacked.with(|stacked| stacked.as_ref().map_or(String::new(), |surface| surface_label(app, surface))));
        let below = col().grow().min_h(0.0).clip().role(Role::Group).label(label).each(
            move || key.get().into_iter().collect::<Vec<_>>(),
            Clone::clone,
            move |_| {
                let Some(surface) = stacked.peek() else { return col() };
                let (front, off) = (own.clone(), own.clone());
                let id = surface.id().to_owned();
                let head = row().h(36.0).shrink(0.0).gap(6.0).align(Align::Center).pad_each(EDGE, 4.0, 14.0, 0.0).children([
                    klein_look::icon(surface_icon(&surface), 12.0).color(muted),
                    words(label, SMALL).color(muted).one_line().grow().min_w(0.0),
                    icon_button("Bring to front", icons::ARROW_UP_TO_LINE, 12.0)
                        .tip("Swap with the tab above")
                        .on_click(move || front.act(PanelAction::Activate(id.clone())))
                        .el(),
                    icon_button("Unstack", icons::X, 12.0).on_click(move || off.act(PanelAction::Stack(None))).el(),
                ]);
                col().grow().min_h(0.0).children([slot(head, app, true).grow_by(0.0).shrink(0.0), slot((parts.render)(&surface, false), app, in_column(app, &surface))])
            },
        );
        col().grow().min_h(0.0).children([divider, below])
    }
}

/// `--after-toggle`: where things begin that have the button for the chats before them.
fn after_toggle(app: App) -> f32 {
    if app.platform.with(|platform| platform == "darwin") { 118.0 } else { 48.0 }
}

fn is_menu_key(key: &Key) -> bool {
    // Hayai has no name for it; these are the codes of Linux and Windows.
    matches!(key, Key::Other(code) if *code == if cfg!(windows) { 0x5D } else { 135 })
}

fn drop_line() -> El {
    col().size(2.0, 18.0).radius(1.0).shrink(0.0).click_through().bg(|| tokens().accent)
}

/// Filling the window, these keep to a column in the middle. Pages, documents and files take all of it.
fn in_column(app: App, surface: &Surface) -> bool {
    use SingletonKind::*;
    match surface {
        Surface::One(Review | Checklist | Run) => true,
        Surface::One(Files) => untrack(|| app.elsewhere().is_none()),
        _ => false,
    }
}
/// What a tab shows, in the middle of the panel when it is in a column.
fn slot(content: El, app: App, column: bool) -> El {
    let big = memo(move || column && app.active_panel.with(|panel| panel.maximized));
    let outer = col().grow().min_h(0.0);
    let room = outer.measured();
    effect(move || {
        let wide = room.get().0 > COLUMN && big.get();
        content.w(if wide { Len::Px(COLUMN) } else { Len::Part(1.0) });
    });
    outer.align(Align::Center).child(content.grow().min_h(0.0))
}
const COLUMN: f32 = 880.0;

/// How much wider than its setting the list of chats is drawn.
const LIST_MORE: f64 = 32.0;
/// The room the list of chats takes from the left.
fn list_width(app: App) -> f32 {
    let panes = app.panes();
    if !panes.chats_shown || panes.chats_over {
        return 0.0;
    }
    let beside = if panes.place == PanelPlace::Beside { SIDE_PANEL_MIN } else { 0.0 };
    let most = (app.window_width.get() - CHAT_MIN - beside).max(SIDEBAR_MIN);
    (panes.layout.sidebar.width + LIST_MORE).min(most) as f32
}
/// It leaves the chat its least width.
fn panel_width(app: App) -> f32 {
    let room = app.window_width.get() as f32 - list_width(app) - CHAT_MIN as f32;
    (app.panes().layout.panel.width as f32).min(room).max(SIDE_PANEL_MIN as f32)
}

/// The side panel, as the last column of the window. It takes its room there, or lies over what is beside it.
pub fn shell(app: App, parts: Parts) -> El {
    let place = memo(move || app.panel_place());
    let easing = Easing::new();
    let wide = memo(move || panel_width(app));
    // Its edge glides only when it was told to; otherwise it follows the pointer or the window at once.
    let glide = eased(move || wide.get(), BASE, EASE);
    let on = easing.on;
    let width = memo(move || if on.get() { glide.get() } else { wide.get() });
    let outer = row().shrink(0.0);
    effect(move || {
        let beside = place.get() == PanelPlace::Beside;
        outer.w(if beside { width.get() } else { 0.0 });
        outer.z(match place.get() {
            PanelPlace::Shut | PanelPlace::Beside => 0,
            PanelPlace::Sheet | PanelPlace::Maximized => 30,
        });
    });
    let open = memo(move || place.get() != PanelPlace::Shut);
    outer.child_if(open, move || frame(app, parts.clone(), place, easing.clone(), width))
}

fn frame(app: App, parts: Parts, place: Signal<PanelPlace>, easing: Easing, width: Signal<f32>) -> El {
    let panel = app.active_panel;
    let (can, second) = (parts.available.clone(), parts.available.clone());
    let visible = memo({
        let can = parts.available.clone();
        move || panel.with(|panel| panel.surfaces.iter().filter(|surface| can(surface)).cloned().collect::<Vec<_>>())
    });
    let front = memo(move || panel.with(|panel| panel.active_surface().filter(|surface| can(surface)).cloned()));
    let stacked = memo(move || {
        let some = front.with(Option::is_some);
        some.then(|| panel.with(|panel| panel.stacked_surface().filter(|surface| second(surface)).cloned())).flatten()
    });
    let own = Frame {
        app, parts, panel, visible, front, stacked,
        tabs: Rc::default(), dragging: signal(None), at: signal((0.0, 0.0)), drop: signal(None), strip: row(),
    };
    let sheet = memo(move || place.get() == PanelPlace::Sheet);
    let beside = memo(move || place.get() == PanelPlace::Beside);
    let aside = col().pin(None, Some(0.0), Some(0.0), Some(0.0)).role(Role::Group).label("Side panel");
    effect(move || {
        let window = app.window_width.get() as f32;
        aside.w(match place.get() {
            PanelPlace::Maximized => {
                window - list_width(app)
            }
            PanelPlace::Sheet => (window * 0.92).min(width.get()),
            _ => width.get(),
        });
    });
    // Beside the chat it stands on the window's ground, or is glass over a picture. Over the chat it is glass too.
    let over = memo(move || !matches!(place.get(), PanelPlace::Beside | PanelPlace::Shut));
    let picture = memo(move || app.settings.with(|settings| backdrop_active(&settings.backdrop)));
    aside.child(col().fill().no_pointer().each(
        move || (over.get() || picture.get()).then(|| over.get()).into_iter().collect::<Vec<_>>(),
        |over| *over,
        |over| {
            let (frost, part) = if over.peek() { (SHEET, None) } else { (WALLPAPER, Some(())) };
            col().fill().frosted(frost, 0.0, move |t| {
                // Dark words over a picture need far more of the ground under them than light ones do.
                t.exact.background.fade(if part.is_some() && t.dark { 0.66 } else { 0.84 }).into()
            })
        },
    ));
    aside.shadows(move || {
        if !sheet.get() {
            return vec![];
        }
        let t = tokens();
        let edge = Shadow { color: t.border, x: 0.0, y: 0.0, blur: 0.0, spread: 1.0 };
        klein_look::surface::stack(&[edge, t.elevation_4[0], t.elevation_4[1]])
    });
    // Beside the chat a line takes the first pixel of its width.
    let inner = col().grow().min_h(0.0).children([own.head(), own.body()]);
    effect(move || _ = inner.pad_each(if beside.get() { 1.0 } else { 0.0 }, 0.0, 0.0, 0.0));
    aside.child(inner);
    aside.child_if(beside, || col().click_through().pin(Some(0.0), Some(0.0), None, Some(0.0)).w(1.0).bg(|| tokens().hairline));
    let grip = easing.clone();
    aside.child_if(beside, move || resizer(app, grip.clone()));
    comes_in(aside, place);

    // What flies along with the pointer.
    let (dragging, at) = (own.dragging, own.at);
    let flying = own.clone();
    aside.child_if(memo(move || dragging.with(Option::is_some)), move || {
        let id = dragging.peek().unwrap_or_default();
        let surface = flying.visible.with_peek(|all| all.iter().find(|surface| surface.id() == id).cloned());
        let Some(surface) = surface else { return col() };
        let start = flying.tab(&id).map(|tab| tab.bounds()).unwrap_or_default();
        let (from, home) = (at.peek(), aside.bounds());
        row().no_pointer().z(5).h(28.0).gap(7.0).pad(8.0, 0.0).align(Align::Center).opacity(0.7).semantics(|s| s.hidden = true)
            .pin(Some(start.x - home.x), Some(start.y - home.y), None, None)
            .offset(move || (at.get().0 - from.0, at.get().1 - from.1))
            .children([
                klein_look::icon(surface_icon(&surface), 14.0).color(foreground),
                words(surface_label(app, &surface), ROW).color(foreground).one_line().max_w(148.0),
            ])
    });

    let keys = own.clone();
    aside.on_key(move |event| {
        if !event.down {
            return false;
        }
        if event.mods.alt && (event.mods.meta || event.mods.ctrl) && matches!(event.key, Key::Left | Key::Right) {
            keys.step(if event.key == Key::Right { 1 } else { -1 });
            return true;
        }
        if event.key != Key::Escape || app.modals.peek() > 0 {
            return false;
        }
        if keys.panel.with_peek(|panel| panel.maximized) {
            keys.act(PanelAction::Maximize(Some(false)));
            return true;
        }
        // Half-written messages stay in view, as does a command that runs.
        if crate::in_written_field() || crate::run::in_view() {
            return false;
        }
        app.close_panel();
        true
    });

    // Closed from inside, the keyboard goes to the composer rather than nowhere.
    on_cleanup(move || {
        after(std::time::Duration::ZERO, move || {
            if app.active_tab.peek().is_some() && focused_field().is_none() {
                app.focus_composer.update(|count| *count += 1);
            }
        });
    });
    let scrim = move || {
        let e = col().pin(None, Some(0.0), Some(0.0), Some(0.0)).bg(|| tokens().overlay).on_click(move || app.close_panel());
        e.focus_ring(false).skip_tab().semantics(|s| s.hidden = true);
        effect(move || _ = e.w(app.window_width.get() as f32));
        fades_in(e, BASE)
    };
    row().h(Len::Part(1.0)).pin(None, Some(0.0), Some(0.0), Some(0.0)).child_if(sheet, scrim).child(aside)
}

fn fades_in(e: El, seconds: f32) -> El {
    if reduced_motion() { e } else { e.play(EASE_CSS.from(Motion::NONE.opacity(0.0), seconds)) }
}

/// Out of a blur beside the chat; a sheet slides in, and what fills the window is there at once.
fn comes_in(aside: El, place: Signal<PanelPlace>) {
    let before = Cell::new(None);
    effect(move || {
        let now = place.get();
        if before.replace(Some(now)) == Some(now) || reduced_motion() {
            return;
        }
        match now {
            PanelPlace::Beside => _ = untrack(|| aside.appear(Appear::In, BASE)),
            PanelPlace::Sheet => _ = aside.play(EASE.from(Motion::NONE.opacity(0.0).at(24.0, 0.0), BASE)),
            PanelPlace::Maximized | PanelPlace::Shut => {}
        }
    });
}
