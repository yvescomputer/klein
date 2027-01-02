//! What the parts of the list share.

use std::collections::HashMap;
use std::time::Duration;

use hayai::*;
use klein_app::App;
use klein_kit::{Feel, IconButton, Size, Tip};
use klein_look::icons::Icon;
use klein_look::motion::{EASE, FAST, eased};
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_wire::ProjectColor;

/// The list's own margin at the sides, and that of what stands in a row.
pub const INSET: f32 = 8.0;
pub const PAD: f32 = 12.0;
/// How much of the list stays free above and below what is brought into view: names and fades lie there.
const CLEAR: f32 = 48.0;

/// A label of a row: as a button has it, without letter spacing.
pub const NAME: Type = Type::new(size::TEXT_UI, 20.0);
pub const SMALL: Type = Type::new(size::TEXT_META, 20.0);

thread_local! {
    static WALL: std::cell::Cell<Option<Signal<bool>>> = const { std::cell::Cell::new(None) };
}
/// Called once, before the list is built.
pub fn watch_wall(app: App) {
    let wall = memo(move || app.settings.with(|settings| klein_app::presets::backdrop_active(&settings.backdrop)));
    WALL.with(|kept| kept.set(Some(wall)));
}
/// The list's quiet grey. Over a picture it is one step stronger: what is behind the glass is not ours to choose.
pub fn muted() -> Color {
    if WALL.with(std::cell::Cell::get).is_some_and(|wall| wall.get()) { tokens().secondary } else { tokens().muted }
}

/// The two lists that scroll by themselves. The arrow keys stay in one.
#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug)]
pub enum Part {
    List,
    Drawer,
}

/// What is being dragged.
#[derive(Clone, PartialEq, Debug)]
pub enum Carried {
    Chat(String),
    Project(String),
}
/// The same, as drop targets tell them apart.
pub struct ChatCargo(pub String);
pub struct ProjectCargo(pub String);

/// A row as the keyboard finds it.
#[derive(Clone, PartialEq, Debug)]
pub struct Stop {
    pub id: String,
    pub nested: bool,
    /// It has no tab open, so no digit opens it.
    pub saved: bool,
}

#[derive(Clone, Copy)]
pub struct Ui {
    pub app: App,
    pub carried: Signal<Option<Carried>>,
    /// The elements of the rows on screen. Nobody follows it: it is looked up.
    pub els: Signal<HashMap<(Part, String), El>>,
    /// What scrolls, by zone.
    pub views: Signal<HashMap<Part, El>>,
    /// The rows of each, top to bottom.
    pub order: Signal<HashMap<Part, Vec<Stop>>>,
    /// The digit that opens each row, while Ctrl is held.
    pub digits: Signal<HashMap<(Part, String), usize>>,
    /// The projects' pictures looked up so far.
    pub pictures: Signal<HashMap<String, Signal<crate::project::Picture>>>,
    /// The first button of the list.
    pub first: Signal<Option<El>>,
    /// The button that narrows the list: its menus hang from it.
    pub filter: Signal<Option<El>>,
}

impl Ui {
    pub fn new(app: App) -> Ui {
        Ui {
            app,
            carried: signal(None),
            els: signal(HashMap::new()),
            views: signal(HashMap::new()),
            order: signal(HashMap::new()),
            digits: signal(HashMap::new()),
            pictures: signal(HashMap::new()),
            first: signal(None),
            filter: signal(None),
        }
    }

    pub fn el(self, zone: Part, id: &str) -> Option<El> {
        self.els.with_peek(|els| els.get(&(zone, id.to_owned())).copied())
    }

    /// Gives a row the keyboard and brings it into view.
    pub fn focus(self, zone: Part, id: &str) {
        if let Some(el) = self.el(zone, id) {
            el.focus();
            self.show(zone, id);
        }
    }

    /// Scrolls a row into view, clear of the names and the fades over the list. At once.
    pub fn show(self, zone: Part, id: &str) {
        let (Some(el), Some(view)) = (self.el(zone, id), self.views.peek().get(&zone).copied()) else { return };
        let (row, seen) = (el.bounds(), view.bounds());
        if row.h <= 0.0 || seen.h <= 0.0 {
            return;
        }
        let clear = CLEAR.min((seen.h - row.h).max(0.0) / 2.0);
        let (over, under) = (seen.y + clear - row.y, row.y + row.h - (seen.y + seen.h - clear));
        let by = if over > 0.0 { -over } else if under > 0.0 { under } else { return };
        let at = view.scrolled().peek().1;
        view.scroll_to(None, Some((at + by).max(0.0)), false);
    }
}

pub trait WithPeek<T> {
    fn with_peek<R>(self, f: impl FnOnce(&T) -> R) -> R;
}
impl<T: 'static> WithPeek<T> for Signal<T> {
    fn with_peek<R>(self, f: impl FnOnce(&T) -> R) -> R {
        untrack(|| self.with(f))
    }
}

/// Once the layout knows of what changes now.
pub fn soon(f: impl FnOnce() + 'static) {
    let f = std::cell::Cell::new(Some(f));
    after(Duration::ZERO, move || {
        if let Some(f) = f.take() {
            f()
        }
    });
}

/// The press that closes a menu may be the one on its own button, whose click would then open it again.
#[derive(Clone, Default)]
pub struct Shutting(std::rc::Rc<(std::cell::Cell<bool>, std::cell::Cell<bool>)>);
impl Shutting {
    /// The menu closed just now.
    pub fn closed(&self) {
        let own = self.0.clone();
        own.0.set(true);
        soon(move || own.0.set(false));
    }
    pub fn watch(&self, button: El) {
        let own = self.0.clone();
        button.on_event(move |event| {
            if let Event::Down(_) = event {
                own.1.set(own.0.get());
            }
            false
        });
    }
    /// Whether this click only closes.
    pub fn take(&self) -> bool {
        self.0.1.take()
    }
}

/// Words on one line that end in dots where there is no more room.
pub fn name<M>(s: impl Prop<String, M>, t: Type, ink: impl Fn() -> Color + 'static) -> El {
    words(s, t).color(ink).one_line().min_w(0.0).shrink(1.0)
}

/// Words on one line that fade out over the last 16 points of the room.
pub fn fading_out(el: El) -> El {
    col().grow().shrink(1.0).min_w(0.0).clip().fade_edges(0.0, 16.0, 0.0, 0.0).child(el.one_line().ellipsis(Ellipsis::None))
}

/// The little arrow after a name that opens something. It points down once that is open.
pub fn caret(open: impl Fn() -> bool + 'static, seen: impl Fn() -> bool + 'static, ink: impl Fn() -> Color + 'static) -> El {
    icon(icons::CHEVRON_RIGHT, 12.0)
        .color(ink)
        .rotate(eased(move || if open() { 90.0 } else { 0.0 }, FAST, EASE))
        .opacity(eased(move || if seen() { 0.8 } else { 0.0 }, FAST, EASE))
}

/// A button as wide as the list, with `content` in it. Hover washes it unless `bare`.
pub fn wide(bare: bool, high: f32, pad: f32, gap: f32, act: impl Fn() + 'static, content: impl FnOnce(Feel) -> Vec<El>) -> El {
    let e = klein_kit::item_button(klein_kit::Kind::Trigger, false, act, |feel| {
        let all = content(feel);
        if bare {
            vec![row().grow().min_w(0.0).align(Align::Center).gap(gap).children(all)]
        } else {
            all
        }
    });
    e.min_h(high).pad_each(pad, 0.0, PAD, 0.0).gap(gap).keep_focus();
    if bare {
        e.bg(Color::CLEAR);
    }
    e
}

/// A small button with a picture in it.
pub fn small_button(name: impl Into<String>, tip: impl Into<String>, i: Icon, act: impl Fn() + 'static) -> El {
    IconButton::new(name.into(), i).size(Size::Xs).on_click(act).el().title(tip.into()).keep_focus()
}

/// A dot, as for something that runs.
pub fn dot(across: f32, ink: impl Fn() -> Color + 'static) -> El {
    col().size(across, across).radius(across / 2.0).bg(ink)
}

pub fn project_color(color: &ProjectColor) -> Color {
    let t = tokens();
    match color {
        ProjectColor::Blue => t.blue,
        ProjectColor::Violet => t.violet,
        ProjectColor::Teal => t.teal,
        ProjectColor::Green => t.green,
        ProjectColor::Amber => t.amber,
        ProjectColor::Rose => t.rose,
        ProjectColor::Slate => t.slate,
        _ => muted(),
    }
}

/// The colour of a mark for a pull request.
pub fn pr_color(pr: &klein_wire::PrState) -> Color {
    use klein_wire::PrState::*;
    match pr {
        Open | Merged => tokens().green,
        Failing => tokens().rose,
        Pending => tokens().amber,
        _ => muted(),
    }
}

/// A key's name as a browser gives it, which the rules for keys are written in.
pub fn web_key(k: &KeyEvent) -> String {
    match k.key {
        Key::Char(c) => match &k.text {
            Some(text) => text.clone(),
            None => c.to_string(),
        },
        Key::Enter => "Enter".into(),
        Key::Tab => "Tab".into(),
        Key::Space => " ".into(),
        Key::Escape => "Escape".into(),
        Key::Backspace => "Backspace".into(),
        Key::Delete => "Delete".into(),
        Key::Insert => "Insert".into(),
        Key::Left => "ArrowLeft".into(),
        Key::Right => "ArrowRight".into(),
        Key::Up => "ArrowUp".into(),
        Key::Down => "ArrowDown".into(),
        Key::Home => "Home".into(),
        Key::End => "End".into(),
        Key::PageUp => "PageUp".into(),
        Key::PageDown => "PageDown".into(),
        Key::F(n) => format!("F{n}"),
        // Keys without a name in Hayai come as the numbers of the system: these are Linux's.
        Key::Other(29 | 97) => "Control".into(),
        Key::Other(42 | 54) => "Shift".into(),
        Key::Other(56 | 100) => "Alt".into(),
        Key::Other(125 | 126) => "Meta".into(),
        Key::Other(127) => "ContextMenu".into(),
        Key::Other(_) => "Unidentified".into(),
    }
}
