//! One page the service draws, and the elements that show it.

use std::cell::{Cell, RefCell};
use std::rc::Rc;

use hayai::*;
use klein_app::{App, SurfaceContext, SurfaceEvent, SurfaceKind, SurfaceSize};
use klein_kit::{At, Entry, Menu, MenuItem};
use klein_wire::{PanelBrowserAction, PanelBrowserState};
use serde_json::{Value, json};

use crate::tiles::Tiles;

/// A page. Clones are the same one. It is open from the first time a view of it has a size, goes out of sight with its
/// last view, and the service keeps it for a while after that.
#[derive(Clone)]
pub struct Page(Rc<Inner>);

struct Inner {
    app: App,
    id: String,
    kind: SurfaceKind,
    tiles: RefCell<Tiles>,
    /// Goes up with every picture.
    drawn: Signal<u64>,
    state: Signal<Option<PanelBrowserState>>,
    error: Signal<Option<String>>,
    cursor: Signal<Cursor>,
    views: Signal<Vec<View>>,
    /// What the service was told last; nothing while it has no such page.
    told: Cell<Option<(SurfaceSize, bool)>>,
    heard: RefCell<Vec<Listener>>,
    /// The views there have been.
    count: Cell<u64>,
}

/// Hears what a page says.
type Listener = Rc<dyn Fn(&Value)>;

#[derive(Clone, Copy)]
struct View {
    number: u64,
    size: Signal<(f32, f32)>,
    shown: Signal<bool>,
}

impl PartialEq for View {
    fn eq(&self, other: &Self) -> bool {
        self.number == other.number
    }
}

impl Page {
    /// Belongs to the scope it is made in.
    pub fn new(app: App, id: impl Into<String>, kind: SurfaceKind) -> Page {
        let page = Page(Rc::new(Inner {
            app,
            id: id.into(),
            kind,
            tiles: RefCell::default(),
            drawn: signal(0),
            state: signal(None),
            error: signal(None),
            cursor: signal(Cursor::Arrow),
            views: signal(Vec::new()),
            told: Cell::new(None),
            heard: RefCell::default(),
            count: Cell::new(0),
        }));
        let own = Rc::downgrade(&page.0);
        app.on_surface(&page.0.id, move |event| {
            if let Some(inner) = own.upgrade() {
                Page(inner).hear(event);
            }
        });
        let own = page.clone();
        effect(move || {
            let scale = klein_look::scale().get();
            let front = own.front();
            let size = front.filter(|view| view.shown.get()).map(|view| view.size.get());
            let size = size.filter(|size| size.0 >= 2.0 && size.1 >= 2.0).map(|(width, height)| SurfaceSize {
                width: width.round(),
                height: height.round(),
                scale,
            });
            untrack(|| own.place(size));
        });
        let own = page.0.clone();
        on_cleanup(move || {
            if own.told.get().is_some_and(|told| told.1) {
                own.app.surface_show(&own.id, false);
            }
        });
        page
    }

    pub fn id(&self) -> &str {
        &self.0.id
    }
    /// Address, title and whether it loads, once the service has said so.
    pub fn state(&self) -> Signal<Option<PanelBrowserState>> {
        self.0.state
    }
    /// Why it could not be opened, or what went wrong since.
    pub fn error(&self) -> Signal<Option<String>> {
        self.0.error
    }
    /// Whether there is a picture of it.
    pub fn drawn(&self) -> bool {
        self.0.drawn.get() > 0
    }
    /// Called with what a visualization or a document says to its chat.
    pub fn on_message(&self, heard: impl Fn(&Value) + 'static) {
        self.0.heard.borrow_mut().push(Rc::new(heard));
    }
    /// The chat's theme and saved state.
    pub fn message(&self, message: Value) {
        self.0.app.surface_message(&self.0.id, message);
    }
    pub fn input(&self, event: Value) {
        self.0.app.surface_input(&self.0.id, event);
    }
    /// What an address bar does with it. An error is kept in `error`.
    pub fn act(&self, action: PanelBrowserAction, url: Option<&str>, done: impl FnOnce(bool) + 'static) {
        let (page, loud) = (self.clone(), action == PanelBrowserAction::Navigate);
        self.0.app.surface_navigate(&self.0.id, &action, url).then(move |answer| match answer {
            Ok(state) => {
                if state.is_some() {
                    page.0.state.set(state);
                }
                done(true);
            }
            Err(why) => {
                if loud {
                    page.0.error.set(Some(why));
                }
                done(false);
            }
        });
    }
    pub fn reload(&self) {
        // The page comes back as a new one, so its old picture stays until then.
        self.act(PanelBrowserAction::Reload, None, |_| ());
    }
    /// Lets the service forget it now.
    pub fn close(&self) {
        if self.0.told.take().is_some() {
            self.0.app.surface_close(&self.0.id);
        }
    }
    /// One pixel of its picture, for tests.
    #[doc(hidden)]
    pub fn pixel(&self, x: u32, y: u32) -> Option<[u8; 4]> {
        self.0.tiles.borrow().pixel(x, y)
    }
    /// How large its picture is, in pixels.
    pub fn picture_size(&self) -> (u32, u32) {
        self.0.tiles.borrow().size()
    }

    fn front(&self) -> Option<View> {
        self.0.views.with(|views| views.last().copied())
    }

    fn place(&self, size: Option<SurfaceSize>) {
        let inner = &self.0;
        match (size, inner.told.get()) {
            (None, Some((size, true))) => {
                inner.told.set(Some((size, false)));
                inner.app.surface_show(&inner.id, false);
            }
            (Some(size), None) => {
                inner.told.set(Some((size, true)));
                let page = self.clone();
                inner.app.surface_open(&inner.id, &inner.kind, size).then(move |opened| match opened {
                    Ok(state) => {
                        // What came since as an event is newer.
                        if page.0.state.with(Option::is_none) {
                            page.0.state.set(Some(state));
                        }
                    }
                    Err(why) => {
                        page.0.told.set(None);
                        page.0.error.set(Some(why));
                    }
                });
            }
            (Some(size), Some((was, shown))) => {
                inner.told.set(Some((size, true)));
                if size != was {
                    inner.app.surface_resize(&inner.id, size);
                }
                if !shown {
                    inner.app.surface_show(&inner.id, true);
                }
            }
            (None, _) => {}
        }
    }

    fn hear(&self, event: SurfaceEvent) {
        let inner = &self.0;
        match event {
            SurfaceEvent::Frame(frame) => {
                if inner.tiles.borrow_mut().take(&frame) {
                    inner.drawn.update(|n| *n += 1);
                }
            }
            SurfaceEvent::Cursor(name) => inner.cursor.set(cursor(&name)),
            SurfaceEvent::State(state) => {
                inner.error.set(state.error.clone());
                inner.state.set(Some(state));
            }
            SurfaceEvent::Message(message) => {
                let all = inner.heard.borrow().clone();
                all.iter().for_each(|heard| heard(&message));
            }
            SurfaceEvent::Context(context) => self.menu(&context),
            SurfaceEvent::Closed => {
                let told = inner.told.take();
                // Shown again meanwhile, it has to be made anew.
                if let Some((size, true)) = told {
                    self.place(Some(size));
                }
            }
        }
    }

    /// The right-click menu for text (main/context-menu.ts).
    fn menu(&self, context: &SurfaceContext) {
        let Some(view) = self.front() else { return };
        let Some(at) = view_el(view.number).map(El::bounds) else { return };
        let edit = |label: &str, command: &'static str, can: bool| {
            let page = self.clone();
            Entry::from(MenuItem::new(label, move || page.input(json!({ "type": "edit", "command": command }))).disabled(!can))
        };
        let mut entries = Vec::new();
        if context.editable {
            entries.extend([
                edit("Cut", "cut", context.can.cut),
                edit("Copy", "copy", context.can.copy),
                edit("Paste", "paste", context.can.paste),
                Entry::Separator,
                edit("Select All", "selectAll", context.can.select_all),
            ]);
        } else if !context.selection.trim().is_empty() {
            entries.push(edit("Copy", "copy", true));
        }
        if !context.link.is_empty() {
            if !entries.is_empty() {
                entries.push(Entry::Separator);
            }
            let link = context.link.clone();
            entries.push(MenuItem::new("Copy Link", move || request(Request::CopyText(link.clone()))).into());
        }
        if !entries.is_empty() {
            Menu::new(At::Point(at.x + context.x, at.y + context.y), entries).open();
        }
    }

    /// Only its picture, while `shown`. It has no size of its own, and what is done to it stays here.
    pub fn picture<M>(&self, shown: impl Prop<bool, M>) -> El {
        let inner = &self.0;
        let number = inner.count.get() + 1;
        inner.count.set(number);
        let page = self.clone();
        let el = canvas(move |to| {
            // Only the newest view has the size the picture is made for.
            if page.front().is_some_and(|view| view.number == number) {
                page.0.drawn.get();
                let fit = matches!(page.0.kind, SurfaceKind::Visualization(_) | SurfaceKind::Video(_));
                page.0.tiles.borrow().draw(to, klein_look::scale().get(), fit);
            }
        });
        let view = View { number, size: el.measured(), shown: klein_kit::live(shown, true) };
        VIEWS.with(|all| all.borrow_mut().push((number, el)));
        let views = inner.views;
        untrack(|| views.update(|all| all.push(view)));
        on_cleanup(move || {
            // As the program ends, this may be gone already.
            _ = VIEWS.try_with(|all| all.borrow_mut().retain(|(of, _)| *of != number));
            views.update(|all| all.retain(|of| of.number != number));
        });
        el
    }

    /// An element that shows it while `shown`. It has no size of its own. `wheel` says whether the page takes the wheel;
    /// where it doesn't, what is around it scrolls.
    pub fn view<M, N>(&self, name: impl Prop<String, M>, shown: impl Prop<bool, N>, wheel: impl Fn() -> bool + 'static) -> El {
        let el = self.picture(shown);
        let look = self.0.cursor;
        effect(move || _ = el.cursor(look.get()));
        let (pointing, page) = (Pointing::default(), self.clone());
        el.clip().focusable().focus_ring(false).role(Role::Group).label(name);
        el.on_event(move |event| pointing.event(&page, el, event));
        let page = self.clone();
        el.on_hover(move |over| {
            if !over {
                page.input(json!({ "type": "leave" }));
            }
        });
        let page = self.clone();
        el.on_key(move |key| page.key(key));
        self.keyboard(el);
        let page = self.clone();
        el.dynamic(move || {
            if !wheel() {
                return Vec::new();
            }
            let (rolled, pinched) = (page.clone(), page.clone());
            let turned = move |dx: f32, dy: f32| {
                let (x, y) = POINTER.get();
                rolled.input(json!({ "type": "wheel", "x": x, "y": y, "dx": dx, "dy": dy }));
                true
            };
            vec![col().fill().on_scroll(turned).on_pinch(move |by| {
                // A browser hears of it as the wheel with Ctrl.
                let (x, y) = POINTER.get();
                let dy = -(1.0 + by).max(0.01).ln() * 100.0;
                pinched.input(json!({ "type": "wheel", "x": x, "y": y, "dx": 0, "dy": dy, "ctrl": true }));
            })]
        })
    }

    /// Tells the page whether it has the keyboard, and the input method where to show its candidates.
    fn keyboard(&self, el: El) {
        let (page, focused, window) = (self.clone(), el.focused(), self.0.app.focused);
        let was = Cell::new(false);
        effect(move || {
            let on = focused.get() && window.get();
            if was.replace(on) == on {
                return;
            }
            untrack(|| {
                page.input(json!({ "type": "focus", "focused": on }));
                let Some(window) = el.window() else { return };
                let (at, (x, y)) = (el.bounds(), POINTER.get());
                let caret = [at.x + x, at.y + y - 10.0, 1.0, 20.0];
                request(Request::Ime(window, on.then_some(caret)));
            });
        });
    }

    fn key(&self, key: &KeyEvent) -> bool {
        let Some((name, code)) = key_code(key) else { return false };
        let typed = match key.key {
            Key::Enter => Some("\r".to_owned()),
            _ => key.text.clone().filter(|text| !text.chars().any(char::is_control)),
        };
        let mut event = json!({
            "type": "key", "down": key.down, "key": name, "code": code, "repeat": key.repeat,
            "shift": key.mods.shift, "ctrl": key.mods.ctrl, "alt": key.mods.alt, "meta": key.mods.meta,
        });
        if let Some(text) = typed.filter(|_| key.down) {
            event["text"] = text.into();
        }
        self.input(event);
        // What isn't for editing may be a shortcut of the window's as well, as it was for Electron's menu.
        let shortcut = key.mods.command() || key.mods.alt;
        let edits = matches!(
            key.key,
            Key::Char('a' | 'c' | 'v' | 'x' | 'z' | 'y')
                | Key::Left
                | Key::Right
                | Key::Up
                | Key::Down
                | Key::Home
                | Key::End
                | Key::Backspace
                | Key::Delete
                | Key::Insert
                | Key::Enter
        );
        !shortcut || edits || key.text.as_deref().is_some_and(|text| !text.is_empty())
    }
}

thread_local! {
    /// The pointer over the page it is on, from that page's corner: the wheel comes without a place.
    static POINTER: Cell<(f32, f32)> = const { Cell::new((0.0, 0.0)) };
    static VIEWS: RefCell<Vec<(u64, El)>> = const { RefCell::new(Vec::new()) };
}

fn view_el(number: u64) -> Option<El> {
    VIEWS.with(|all| all.borrow().iter().rev().find(|(of, _)| *of == number).map(|(_, el)| *el))
}

/// The buttons that are down, and where.
#[derive(Default)]
struct Pointing {
    down: RefCell<Vec<(PointerButton, u8)>>,
    at: Cell<(f32, f32)>,
}

impl Pointing {
    fn event(&self, page: &Page, el: El, event: &Event) -> bool {
        let say = |kind: &str, at: &PointerEvent, button: Option<(&str, u8)>| {
            let mut event = json!({
                "type": kind, "x": at.x, "y": at.y,
                "shift": at.mods.shift, "ctrl": at.mods.ctrl, "alt": at.mods.alt, "meta": at.mods.meta,
            });
            if let Some((button, clicks)) = button {
                event["button"] = button.into();
                event["clicks"] = clicks.into();
            }
            page.input(event);
        };
        match event {
            Event::Move(at) => {
                self.at.set((at.x, at.y));
                POINTER.set((at.x, at.y));
                say("move", at, None);
                !self.down.borrow().is_empty()
            }
            Event::Down(at) => {
                POINTER.set((at.x, at.y));
                let history = match at.button {
                    PointerButton::Back => Some(PanelBrowserAction::Back),
                    PointerButton::Forward => Some(PanelBrowserAction::Forward),
                    _ => None,
                };
                if let Some(action) = history {
                    if matches!(page.0.kind, SurfaceKind::Browser(_)) {
                        page.act(action, None, |_| ());
                    }
                    return true;
                }
                let Some(name) = button(at.button) else { return false };
                el.focus();
                self.down.borrow_mut().push((at.button, at.clicks));
                say("down", at, Some((name, at.clicks)));
                true
            }
            Event::Up(at) => {
                let Some(name) = button(at.button) else { return false };
                let held = {
                    let mut down = self.down.borrow_mut();
                    let held = down.iter().position(|(of, _)| *of == at.button);
                    held.map(|held| down.remove(held))
                };
                if let Some((_, clicks)) = held {
                    say("up", at, Some((name, clicks)));
                }
                true
            }
            // No release follows, but the page waits for one.
            Event::Cancel => {
                let (x, y) = self.at.get();
                for (of, clicks) in self.down.take() {
                    if let Some(name) = button(of) {
                        page.input(json!({ "type": "up", "x": x, "y": y, "button": name, "clicks": clicks }));
                    }
                }
                true
            }
            Event::Ime(Ime::Preedit { text, cursor }) => {
                let place = |at: usize| text.get(..at).unwrap_or(text).encode_utf16().count();
                let (start, end) = cursor.map_or((place(text.len()), place(text.len())), |(a, b)| (place(a), place(b)));
                page.input(json!({ "type": "compose", "text": text, "start": start, "end": end }));
                true
            }
            Event::Ime(Ime::Commit(text)) | Event::Paste(text) => {
                page.input(json!({ "type": "text", "text": text }));
                true
            }
            _ => false,
        }
    }
}

fn button(of: PointerButton) -> Option<&'static str> {
    Some(match of {
        PointerButton::Left => "left",
        PointerButton::Middle => "middle",
        PointerButton::Right => "right",
        _ => return None,
    })
}

fn cursor(name: &str) -> Cursor {
    match name {
        "pointer" => Cursor::Hand,
        "text" | "vertical-text" => Cursor::Text,
        "grab" => Cursor::Grab,
        "grabbing" => Cursor::Grabbing,
        "e-resize" | "w-resize" | "ew-resize" | "col-resize" => Cursor::ResizeH,
        "n-resize" | "s-resize" | "ns-resize" | "row-resize" => Cursor::ResizeV,
        "ne-resize" | "sw-resize" | "nesw-resize" => Cursor::ResizeNesw,
        "nw-resize" | "se-resize" | "nwse-resize" => Cursor::ResizeNwse,
        "crosshair" | "cell" => Cursor::Crosshair,
        "not-allowed" | "no-drop" => Cursor::NotAllowed,
        "none" => Cursor::Hidden,
        "move" | "all-scroll" => Cursor::Move,
        "wait" => Cursor::Wait,
        "progress" => Cursor::Progress,
        "help" => Cursor::Help,
        "copy" | "alias" => Cursor::Copy,
        "zoom-in" => Cursor::ZoomIn,
        "zoom-out" => Cursor::ZoomOut,
        _ => Cursor::Arrow,
    }
}

/// `key` and `code` as a web page sees them. Hayai tells which character a key has and not where it is, so the place is that
/// of a US keyboard. Nothing for a key that has no name there.
pub fn key_code(key: &KeyEvent) -> Option<(String, String)> {
    let named = |name: &str| Some((name.to_owned(), name.to_owned()));
    match key.key {
        Key::Char(c) => {
            let code = match c {
                'a'..='z' => format!("Key{}", c.to_ascii_uppercase()),
                '0'..='9' => format!("Digit{c}"),
                _ => match c {
                    '-' | '_' => "Minus",
                    '=' | '+' => "Equal",
                    '[' | '{' => "BracketLeft",
                    ']' | '}' => "BracketRight",
                    '\\' | '|' => "Backslash",
                    ';' | ':' => "Semicolon",
                    '\'' | '"' => "Quote",
                    '`' | '~' => "Backquote",
                    ',' | '<' => "Comma",
                    '.' | '>' => "Period",
                    '/' | '?' => "Slash",
                    _ => "",
                }
                .to_owned(),
            };
            let shifted = || if key.mods.shift { c.to_uppercase().to_string() } else { c.to_string() };
            Some((key.text.clone().filter(|text| !text.chars().any(char::is_control) && !text.is_empty()).unwrap_or_else(shifted), code))
        }
        Key::Enter => named("Enter"),
        Key::Tab => named("Tab"),
        Key::Space => Some((" ".to_owned(), "Space".to_owned())),
        Key::Escape => named("Escape"),
        Key::Backspace => named("Backspace"),
        Key::Delete => named("Delete"),
        Key::Insert => named("Insert"),
        Key::Left => named("ArrowLeft"),
        Key::Right => named("ArrowRight"),
        Key::Up => named("ArrowUp"),
        Key::Down => named("ArrowDown"),
        Key::Home => named("Home"),
        Key::End => named("End"),
        Key::PageUp => named("PageUp"),
        Key::PageDown => named("PageDown"),
        Key::F(n) => named(&format!("F{n}")),
        Key::Other(_) => None,
    }
}

