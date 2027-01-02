//! A folder on another computer: walk through its folders, make new ones, and take the one the agent is to work in.

use crate::common::*;
use hayai::*;
use klein_app::App;
use klein_kit::{Button, Dialog, IconButton, Size, TextField, Tip, Variant, dialog_error, dialog_head, fading, spinner};
use klein_look::{Type, fade, icons, motion, size, surface::Frost, tokens, words};
use klein_wire::{FolderEntry, FolderListing};
use std::{cell::{Cell, RefCell}, collections::HashMap, rc::Rc, time::Duration};

/// A double click on a folder above is a hurried click and no wish to type a path. By the second one the answer may have come
/// and made that folder the current one, so it goes by the time.
const HURRIED: f64 = 1000.0;

pub fn watch(app: App) {
    follow(app, move || app.browsing.get(), move || app.close_folders(), move |connection, done| {
        let server = server_name(app, &connection);
        folders(app, connection, server, move |path, failed| app.choose_folder(&path).then(move |r| if let Err(e) = r { failed(e) }), move || done())
    });
}

pub fn server_name(app: App, connection: &str) -> String {
    app.connections.with(|c| c.iter().find(|c| c.id == connection).map(|c| c.label.clone())).unwrap_or_else(|| "the server".into())
}

/// The folders on the way to this one, by name. On a server that only offers its projects it starts at the list of those.
fn crumbs(l: &FolderListing) -> Vec<(String, Option<String>)> {
    let top = ("Projects".to_string(), None);
    let Some(path) = &l.path else { return vec![top] };
    let mut at = String::new();
    let all: Vec<_> = path.split('/').filter(|p| !p.is_empty()).map(|p| {
        at = format!("{at}/{p}");
        (p.to_string(), Some(at.clone()))
    }).collect();
    if !l.restricted {
        return [("/".to_string(), Some("/".to_string()))].into_iter().chain(all).collect();
    }
    let depth = l.root.as_ref().unwrap_or(path).split('/').filter(|p| !p.is_empty()).count();
    [top].into_iter().chain(all.into_iter().skip(depth.saturating_sub(1))).collect()
}

fn called(path: &str) -> &str {
    if path == "/" { "/" } else { leaf(path) }
}

type Choose = Rc<dyn Fn(String, Rc<dyn Fn(String)>)>;

#[derive(Clone)]
struct Browser {
    app: App,
    connection: Rc<str>,
    listing: Signal<Option<FolderListing>>,
    loading: Signal<bool>,
    error: Signal<Option<String>>,
    selected: Signal<Option<String>>,
    history: Signal<Vec<Option<String>>>,
    filter: Signal<String>,
    hidden: Signal<bool>,
    naming: Signal<bool>,
    name: Signal<String>,
    typing: Signal<bool>,
    path: Signal<String>,
    busy: Signal<bool>,
    /// Only the answer to the last question counts, and it can be asked again.
    asked: Rc<RefCell<(u32, Option<String>)>>,
    clicked: Rc<Cell<f64>>,
    list: Signal<Option<El>>,
    rows: Rc<RefCell<HashMap<String, El>>>,
    choose: Choose,
    there: Rc<dyn Fn() -> bool>,
}

impl Browser {
    fn focus(&self) {
        if let Some(l) = self.list.peek() {
            l.focus();
        }
    }
    fn load(&self, path: Option<String>, select: Option<String>, then: impl FnOnce() + 'static) {
        let mine = {
            let mut a = self.asked.borrow_mut();
            *a = (a.0 + 1, path.clone());
            a.0
        };
        self.loading.set(true);
        self.error.set(None);
        let me = self.clone();
        self.app.list_folders_on(&self.connection, path.as_deref()).then(move |r| {
            if !(me.there)() || me.asked.borrow().0 != mine {
                return;
            }
            me.loading.set(false);
            match r {
                Ok(l) => {
                    me.listing.set(Some(l));
                    me.filter.set(String::new());
                    me.naming.set(false);
                    // A folder opens at its top; Back and Up go to the folder they came from instead.
                    if select.is_none() && let Some(l) = me.list.peek() {
                        l.scroll_to(None, Some(0.0), false);
                    }
                    me.selected.set(select);
                    me.focus();
                    then();
                }
                Err(e) => me.error.set(Some(e)),
            }
        });
    }
    fn here(&self) -> Option<String> {
        self.listing.with(|l| l.as_ref().and_then(|l| l.path.clone()))
    }
    fn go(&self, path: Option<String>, select: Option<String>) {
        let (from, history, to) = (self.here(), self.history, path.clone());
        // Only a folder that did open goes into the history of Back.
        self.load(path, select, move || if to != from { history.update(|h| h.push(from)) });
        self.focus();
    }
    fn back(&self) {
        let Some(last) = self.history.with(|h| h.last().cloned()).filter(|_| !self.loading.peek()) else { return };
        let history = self.history;
        self.load(last, self.here(), move || history.update(|h| _ = h.pop()));
    }
    fn can_go_up(&self) -> bool {
        self.listing.with(|l| l.as_ref().is_some_and(|l| l.path.is_some() && (l.parent.is_some() || l.restricted)))
    }
    fn up(&self) {
        if self.can_go_up() && !self.loading.peek() {
            self.go(self.listing.with(|l| l.as_ref().and_then(|l| l.parent.clone())), self.here());
        }
    }
    fn entries(&self) -> Vec<FolderEntry> {
        let needle = self.filter.with(|f| f.trim().to_lowercase());
        let hidden = self.hidden.get();
        self.listing.with(|l| {
            let Some(l) = l else { return vec![] };
            l.entries.iter().filter(|e| (hidden || !e.name.starts_with('.') || l.path.is_none()) && (needle.is_empty() || e.name.to_lowercase().contains(&needle))).cloned().collect()
        })
    }
    /// The selection only counts while its row is shown: a folder the filter took away is never what Enter acts on. It is kept,
    /// so that it is back without the filter.
    fn current(&self) -> Option<String> {
        self.selected.get().filter(|s| self.entries().iter().any(|e| e.path == *s))
    }
    fn target(&self) -> Option<String> {
        self.current().or_else(|| self.here())
    }
    fn take(&self) {
        let Some(path) = untrack(|| self.target()).filter(|_| !self.busy.peek()) else { return };
        self.busy.set(true);
        self.error.set(None);
        let me = self.clone();
        (self.choose)(path, Rc::new(move |e| if (me.there)() {
            me.error.set(Some(e));
            me.busy.set(false);
        }));
    }
    fn create(&self) {
        let name = self.name.with(|n| n.trim().to_string());
        let Some(parent) = self.here().filter(|_| !name.is_empty()) else { return self.naming.set(false) };
        self.busy.set(true);
        self.error.set(None);
        let me = self.clone();
        self.app.make_folder_on(&self.connection, &parent, &name).then(move |r| {
            if !(me.there)() {
                return;
            }
            me.busy.set(false);
            match r {
                Ok(path) => me.load(Some(parent), Some(path), || ()),
                Err(e) => me.error.set(Some(e)),
            }
        });
    }
    fn type_path(&self) {
        self.path.set(self.here().unwrap_or_default());
        self.typing.set(true);
    }
    fn key(&self, k: &KeyEvent) -> bool {
        let entries = untrack(|| self.entries());
        // The rows are those of the folder before until the answer comes.
        if self.loading.peek() && matches!(k.key, Key::Enter | Key::Right | Key::Left | Key::Backspace) {
            return true;
        }
        let current = untrack(|| self.current());
        let at = entries.iter().position(|e| Some(&e.path) == current.as_ref());
        let last = entries.len().saturating_sub(1);
        let pick = |i: usize| if let Some(e) = entries.get(i) { self.selected.set(Some(e.path.clone())) };
        match k.key {
            Key::Down => pick(at.map_or(0, |i| (i + 1).min(last))),
            Key::Up => pick(at.map_or(last, |i| i.saturating_sub(1))),
            Key::Home => pick(0),
            Key::End => pick(last),
            Key::Enter if k.mods.ctrl || k.mods.meta || current.is_none() => self.take(),
            Key::Enter | Key::Right => if current.is_some() { self.go(current, None) },
            Key::Backspace if !self.filter.with(String::is_empty) => self.filter.update(|f| _ = f.pop()),
            Key::Left | Key::Backspace => self.up(),
            _ if !k.mods.ctrl && !k.mods.alt && !k.mods.meta => {
                // Typing filters.
                let Some(t) = k.text.clone().or((k.key == Key::Space).then(|| " ".into())).filter(|t| t.chars().count() == 1 && !t.chars().any(char::is_control)) else { return false };
                self.filter.update(|f| f.push_str(&t));
            }
            _ => return false,
        }
        true
    }
}

/// `choose` gets the folder, and something to call when that did not work. It closes the dialog itself when it did.
pub fn folders(app: App, connection: String, server: String, choose: impl Fn(String, Rc<dyn Fn(String)>) + 'static, done: impl Fn() + 'static) -> Overlay {
    let (filter, naming, typing) = (signal(String::new()), signal(false), signal(false));
    let title = format!("Choose a folder on {server}");
    let step_back = move || {
        if naming.peek() {
            naming.set(false);
        } else if typing.peek() {
            typing.set(false);
        } else if !filter.with(String::is_empty) {
            filter.set(String::new());
        } else {
            return false;
        }
        true
    };
    Dialog::new(title.clone()).width(620.0).bare().on_escape(step_back).on_close(done).open(move |close| {
        let b = Browser {
            app, connection: connection.into(), listing: signal(None), loading: signal(true), error: signal(None), selected: signal(None), history: signal(vec![]), filter, hidden: signal(false), naming,
            name: signal(String::new()), typing, path: signal(String::new()), busy: signal(false), asked: Rc::default(), clicked: Rc::new(Cell::new(f64::MIN)), list: signal(None), rows: Rc::default(),
            choose: Rc::new(choose), there: Rc::new(here()),
        };
        let list = the_list(&b, &server);
        b.load(None, None, || ());
        let (t, me, error, listing) = (b.clone(), b.clone(), b.error, b.listing);
        let hint = memo(move || listing.with(|l| l.as_ref().is_some_and(|l| l.path.is_none() && l.restricted)) && t.current().is_none());
        let (t, only) = (b.clone(), server.clone());
        let target = memo(move || t.target());
        let said = move || if hint.get() { format!("{only} only lets agents work inside its projects.") } else { target.get().unwrap_or_default() };
        let (busy, off) = (b.busy, memo(move || target.get().is_none() || b.busy.get()));
        let open = row().swap(memo(move || busy.get() && !naming.get()), move |on: bool| {
            let me = me.clone();
            let label = move || target.get().map_or("Open".to_string(), |t| format!("Open \u{201c}{}\u{201d}", called(&t)));
            let b = Button::new(label).variant(Variant::Primary).disabled(off).tip("Open the selected folder  Ctrl+Enter").on_click(move || me.take());
            if on { b.lead(|ink| spinner(14.0).color(ink)) } else { b }.el()
        });
        let failed = memo(move || error.with(Option::is_some) && listing.with(Option::is_some));
        col().shrink(1.0).min_h(0.0).gap(8.0).pad(0.0, 20.0).children([
            inset(dialog_head(title, Some(icons::SERVER), [], signal(true), close.act())),
            inset(bar(&b)),
            inset(tools(&b)),
            list,
            col().shrink(0.0).visible(failed).child_if(failed, move || inset(col().pad_each(0.0, 4.0, 0.0, 0.0).child(dialog_error(move || error.get().unwrap_or_default())))),
            inset(row().align(Align::Center).gap(8.0).pad_each(0.0, 4.0, 0.0, 0.0).children([
                words(said, Type::META).color(|| tokens().muted).one_line().grow().min_w(0.0).title(move || if hint.get() { String::new() } else { target.get().unwrap_or_default() }),
                Button::new("Cancel").on_click(close.act()).el(),
                open,
            ])),
        ])
    })
}

fn small_icon(name: &'static str, i: klein_look::icons::Icon) -> IconButton {
    IconButton::painted(name, move |ink| klein_look::icon(i, 14.0).color(ink))
}

fn bar(b: &Browser) -> El {
    let (me, history) = (b.clone(), b.history);
    let back = small_icon("Back", icons::ARROW_LEFT).disabled(move || history.with(Vec::is_empty)).on_click(move || me.back()).el();
    let (me, can) = (b.clone(), b.clone());
    let up = small_icon("Up", icons::ARROW_UP).tip("Enclosing folder  \u{2190}").disabled(move || !can.can_go_up()).on_click(move || me.up()).el();
    let (me, listing) = (b.clone(), b.listing);
    let home = memo(move || listing.with(|l| l.as_ref().and_then(|l| l.home.clone())));
    let (me2, me3, typing) = (b.clone(), b.clone(), b.typing);
    let (loading, edit) = (b.loading, b.clone());
    // The gap of 2 goes with what is not there.
    let after = |e: El| row().pad_each(0.0, 0.0, 2.0, 0.0).child(e);
    row().align(Align::Center).children([
        after(back), after(up),
        row().shrink(0.0).child_if(memo(move || home.with(Option::is_some)), move || {
            let me = me.clone();
            row().pad_each(0.0, 0.0, 2.0, 0.0).child(small_icon("Home", icons::HOME).on_click(move || me.go(home.peek(), None)).el())
        }),
        row().grow().min_w(0.0).swap(typing, move |on: bool| if on { path_field(&me2) } else { path_crumbs(&me3).offset((-4.0, 0.0)) }),
        row().shrink(0.0).child_if(memo(move || loading.get() && listing.with(Option::is_some)), || row().pad(8.0, 0.0).child(spinner(14.0).color(|| tokens().muted).label("Loading"))),
        row().pad_each(2.0, 0.0, 0.0, 0.0).child(small_icon("Type a path", icons::PENCIL).tip("Go to a path").on_click(move || edit.type_path()).el()),
    ])
}

fn path_field(b: &Browser) -> El {
    let me = b.clone();
    let path = b.path;
    let e = TextField::new(path).typed(Type::META).label("Folder path").hint("/path/on/the/server").autofocus().on_submit(move |t| {
        let t = t.trim();
        if t.is_empty() {
            return;
        }
        let home = me.listing.with(|l| l.as_ref().and_then(|l| l.home.clone())).unwrap_or_else(|| "~".into());
        let to = match t.strip_prefix('~') {
            Some(rest) if rest.is_empty() || rest.starts_with('/') => format!("{home}{rest}"),
            _ => t.to_string(),
        };
        me.go(Some(to), None);
        me.typing.set(false);
    }).el().grow();
    let (on, had, typing) = (e.focused(), Cell::new(false), b.typing);
    effect(move || if had.replace(on.get()) && !on.get() { typing.set(false) });
    row().grow().pad_each(4.0, 0.0, 0.0, 0.0).child(e)
}

fn path_crumbs(b: &Browser) -> El {
    let me = b.clone();
    let asks = {
        let me = b.clone();
        move |on_crumb: bool| {
            if !on_crumb || now_ms() - me.clicked.get() >= HURRIED {
                me.type_path();
            }
        }
    };
    let a = asks.clone();
    row().align(Align::Center).grow().min_w(0.0).clip().h(28.0).on_double_click(move |_| a(false)).dynamic(move || {
        let Some(l) = me.listing.get() else { return vec![] };
        let all = crumbs(&l);
        let last = all.len() - 1;
        let mut before = String::new();
        all.into_iter().enumerate().map(|(i, (label, path))| {
            let bar = i > 0 && label != "/" && before != "/";
            before.clone_from(&label);
            let (me, asks) = (me.clone(), asks.clone());
            let now = i == last;
            let e = row().pad(4.0, 4.0).radius(size::RADIUS_XS).min_w(0.0);
            let over = e.hovered();
            let ty = if now { Type::UI.weight(size::MEDIUM) } else { Type::UI };
            e.child(words(label.clone(), ty).color(move || if now || over.get() { tokens().foreground } else { tokens().muted }).one_line());
            e.role(Role::Button).label(label).selected(now).cursor(if now { Cursor::Arrow } else { Cursor::Hand }).on_double_click(move |_| asks(true)).on_click(move || if !now {
                me.clicked.set(now_ms());
                me.go(path.clone(), None);
            });
            let whole = row().align(Align::Center).shrink(if now { 0.0 } else { 1.0 }).min_w(0.0);
            if bar {
                whole.child(row().pad(1.0, 0.0).shrink(0.0).child(words("/", Type::UI).color(|| tokens().muted)));
            }
            whole.child(e)
        }).collect()
    })
}

fn now_ms() -> f64 {
    klein_model::time::now()
}

fn tools(b: &Browser) -> El {
    let (me, filter, hidden, listing) = (b.clone(), b.filter, b.hidden, b.listing);
    let input = TextField::new(filter).inline().label("Filter folders").hint("Filter").el().grow().min_w(0.0);
    input.on_key(move |k| {
        if !k.down {
            return false;
        }
        if !matches!(k.key, Key::Down | Key::Enter) {
            return false;
        }
        let all = untrack(|| me.entries());
        if k.key == Key::Enter && all.len() == 1 {
            me.go(Some(all[0].path.clone()), None);
        } else {
            me.selected.set(all.first().map(|e| e.path.clone()));
            me.focus();
        }
        true
    });
    let boxed = filter_box(input, 8.0);
    let (named, b) = (move || if hidden.get() { "Hide hidden folders".to_string() } else { "Show hidden folders".into() }, b.clone());
    let eye = IconButton::painted(named, move |ink| row().swap(hidden, move |on: bool| klein_look::icon(if on { icons::EYE } else { icons::EYE_OFF }, 14.0).color(ink))).pressed(hidden).on_click(move || hidden.update(|h| *h = !*h)).el();
    let new = small_icon("New folder", icons::FOLDER_PLUS).disabled(move || listing.with(|l| l.as_ref().is_none_or(|l| l.path.is_none()))).on_click(move || {
        b.name.set(String::new());
        b.naming.set(true);
    }).el();
    row().align(Align::Center).gap(4.0).children([row().grow().min_w(0.0).pad_each(0.0, 0.0, 4.0, 0.0).child(boxed), eye, new])
}

fn the_list(b: &Browser, server: &str) -> El {
    let (loading, listing, naming) = (b.loading, b.listing, b.naming);
    // Only when it takes a while do the rows fade.
    let dim = signal(false);
    let wait = Rc::new(Cell::new(None::<Timer>));
    let w = wait.clone();
    effect(move || {
        if let Some(t) = w.take() {
            t.stop();
        }
        if loading.get() { w.set(Some(after(Duration::from_millis(120), move || dim.set(true)))) } else { dim.set(false) }
    });
    on_cleanup(move || if let Some(t) = wait.take() { t.stop() });
    let faded = motion::eased(move || if dim.get() { 0.5 } else { 1.0 }, motion::FAST, motion::EASE_CSS);

    let me = b.clone();
    let shown = memo(move || me.entries());
    let me = b.clone();
    let rows = col().opacity(faded).each(shown, |e| e.path.clone(), move |e| entry(&me, e.get()));
    let me = b.clone();
    let new = col().shrink(0.0).child_if(naming, move || name_field(&me));
    let filter = b.filter;
    let empty = memo(move || {
        let none = !loading.get() && listing.with(Option::is_some) && shown.with(Vec::is_empty) && !naming.get();
        none.then(|| {
            if !filter.with(String::is_empty) { "No folders match." } else if listing.with(|l| l.as_ref().is_some_and(|l| l.path.is_none())) { "This server offers no projects." } else { "No folders inside." }
        })
    });
    let quiet = |s: &str| col().pad(8.0, 8.0).child(words(s.to_string(), Type::UI).color(|| tokens().muted));
    let error = b.error;
    let (me, server) = (b.clone(), server.to_string());
    let failed = move || {
        let me = me.clone();
        col().align(Align::Start).pad(8.0, 8.0).gap(10.0).role(Role::Alert).children([
            row_icon(icons::TRIANGLE_ALERT, 16.0),
            col().gap(4.0).children([
                words(format!("Couldn't load the folders on {server}."), Type::UI).color(|| tokens().foreground).max_w(420.0),
                words(move || error.get().unwrap_or_default(), Type::META.line(20.0)).color(|| tokens().muted).max_w(420.0).selectable(),
            ]),
            Button::new("Try again").size(Size::Sm).icon(icons::ROTATE_CCW, 14.0).on_click(move || {
                let to = me.asked.borrow().1.clone();
                me.load(to, None, || ());
            }).el(),
        ])
    };
    let content = col().children([
        new, rows,
        col().swap(empty, move |s: Option<&'static str>| s.map_or_else(nothing, quiet)),
        col().child_if(memo(move || !loading.get() && listing.with(Option::is_none) && error.with(Option::is_some)), failed),
        col().child_if(memo(move || listing.with(|l| l.as_ref().is_some_and(|l| l.truncated == Some(true)))), move || quiet("Only the first 2,000 folders are shown.")),
    ]);
    let (whole, view) = scrolling(content, 12.0, 0.0, 0.0);
    b.list.set(Some(view));
    let me = b.clone();
    let on = view.focused();
    view.grow().focusable().role(Role::List).label("Folders").on_key(move |k| k.down && on.peek() && me.key(k));
    effect(move || {
        let on = loading.get();
        view.semantics(|s| s.busy = on);
        view.cursor(if on { Cursor::Progress } else { Cursor::Arrow });
    });
    let window = window_size(this_window());
    effect(move || _ = whole.h((window.get().1 * 0.46).min(420.0)));
    let (rows, selected) = (b.rows.clone(), b.selected);
    effect(move || {
        let Some(s) = selected.get() else { return };
        let rows = rows.clone();
        after(Duration::ZERO, move || if let Some(e) = rows.borrow().get(&s) { _ = e.reveal() });
    });
    whole.child_if(memo(move || loading.get() && listing.with(Option::is_none)), || {
        let e = row().fill().center().child(spinner(14.0).color(|| tokens().muted));
        effect(move || _ = e.material(Frost::blur(10.0).material(fade(tokens().popover, 0.6))));
        e
    });
    whole
}

fn name_field(b: &Browser) -> El {
    let (me, busy, name, naming) = (b.clone(), b.busy, b.name, b.naming);
    let e = TextField::new(name).inline().label("New folder name").hint("New folder name").plain_hint().autofocus().disabled(busy).on_submit(move |_| me.create()).el().grow();
    let (on, had) = (e.focused(), Cell::new(false));
    effect(move || if had.replace(on.get()) && !on.get() && name.with(|n| n.trim().is_empty()) { naming.set(false) });
    row().align(Align::Center).gap(10.0).min_h(32.0).pad(8.0, 0.0).radius(size::ITEM_RADIUS).bg(|| tokens().selected).children([klein_look::icon(icons::FOLDER, 16.0).color(|| tokens().foreground).shrink(0.0), e])
}

fn entry(b: &Browser, e: FolderEntry) -> El {
    let (path, me) = (e.path.clone(), b.clone());
    let on = memo(move || me.selected.with(|s| *s == Some(path.clone())));
    let el = row().align(Align::Center).gap(10.0).min_h(32.0).pad(8.0, 0.0).radius(size::ITEM_RADIUS).shrink(0.0).cursor(Cursor::Hand);
    let over = el.hovered();
    el.bg(move || if on.get() { tokens().selected } else if over.get() { tokens().hover } else { Color::CLEAR });
    let ink = fading(move || if on.get() { tokens().foreground } else { tokens().muted });
    let repo = e.repo == Some(true);
    el.child(klein_look::icon(if repo { icons::FOLDER_GIT2 } else { icons::FOLDER }, 16.0).color(ink).shrink(0.0));
    el.child(words(e.name.clone(), Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground).one_line().grow().min_w(0.0));
    if repo {
        el.child(words("git", Type::new(size::TEXT_META, 20.0)).color(|| tokens().muted).shrink(0.0));
    }
    let (me, path) = (b.clone(), e.path.clone());
    // The list keeps the keyboard, or its arrow keys would end at the row that was pressed.
    el.role(Role::ListItem).selected(on).keep_focus().skip_tab().focus_ring(false).title(e.path.clone()).on_click(move || {
        me.selected.set(Some(path.clone()));
        me.focus();
    });
    let (me, path) = (b.clone(), e.path.clone());
    el.on_double_click(move |_| if !me.loading.peek() { me.go(Some(path.clone()), None) });
    b.rows.borrow_mut().insert(e.path, el);
    el
}
