//! Terminals (terminal.ts, panel-terminal.tsx, machine-terminal.tsx). alacritty_terminal reads what the shell prints and keeps
//! the cells; the rest, which was xterm.js, is here: how it is drawn, and what keys and the pointer do.

mod keys;
mod paint;
mod screen;

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use alacritty_terminal::selection::SelectionType;
use alacritty_terminal::term::TermMode;
use hayai::*;
use klein_app::{App, Shell, ShellEnd, ShellWrite};
use klein_kit::{At, Button, Entry, IconButton, Menu, MenuItem, Size, Tip, Variant, fading};
use klein_look::motion::{EASE, eased};
use klein_look::{Type, fade, icon, icons, size, tokens, words};
use klein_model::shared::ipc::LOCAL_CONNECTION_ID;

use crate::documents::PANEL_X;
use keys::{Mouse, Pressed};
use paint::Cells;
use screen::{HIGH, Look, Screen};

/// Half of the time from one blink to the next.
const BLINK: Duration = Duration::from_millis(500);
/// What xterm.js keeps free at the right for its scrollbar.
const BAR: f32 = 14.0;

/// A terminal on screen: its element, and the one that has the keyboard.
struct View {
    all: El,
    cells: El,
}

/// Shows `screen` and brings it keys and pointer. `sized` hears how many columns and rows there is room for.
fn view(app: App, screen: Rc<Screen>, name: String, controls: impl Fn() + 'static, sized: impl Fn(usize, usize) + 'static) -> View {
    let (measured, link, lit) = (signal(0.0f32), signal(None::<String>), signal(true));
    let wide = signal(7.8f32);
    let cells = widget(Cells {
        screen: screen.clone(),
        palette: untrack(|| screen.look.palette()),
        wide: 7.8,
        focused: false,
        lit: true,
        composing: String::new(),
        link: None,
        measured,
    });
    let cells = cells.fill().focusable().focus_ring(false).cursor(Cursor::Text).role(Role::TextInput).label(name);

    let (room, own) = (cells.measured(), screen.clone());
    effect(move || {
        let ((width, height), letter) = (room.get(), measured.get());
        if width < 2.0 || height < 2.0 || letter <= 0.0 {
            return;
        }
        let cols = (((width - BAR) / letter).floor() as usize).max(2);
        let rows = ((height / HIGH).floor() as usize).max(1);
        // All of them together end on a whole pixel.
        wide.set((letter * cols as f32).round() / cols as f32);
        untrack(|| {
            own.resize(cols, rows);
            sized(cols, rows);
        });
    });

    let (focused, own) = (cells.focused(), screen.clone());
    let has = memo(move || focused.get() && app.focused.get());
    effect(move || {
        let (palette, wide, focused, lit, link) = (own.look.palette(), wide.get(), has.get(), lit.get(), link.get());
        own.met.set(own.met.get() || focused);
        cells.with_widget(|all: &mut Cells| {
            let same = all.palette == palette && all.wide == wide && all.focused == focused && all.lit == lit && all.link == link;
            (all.palette, all.wide, all.focused, all.lit, all.link) = (palette, wide, focused, lit, link);
            (if same { Redo::Nothing } else { Redo::Paint }, ())
        });
    });
    let changed = screen.changed;
    effect(move || {
        changed.get();
        cells.repaint();
    });

    // The cursor blinks from the last thing that happened.
    let (woken, timer) = (screen.woken, Cell::new(None::<Timer>));
    effect(move || {
        woken.get();
        if let Some(old) = timer.take() {
            old.stop();
        }
        untrack(|| lit.set(true));
        if has.get() {
            timer.set(Some(every(BLINK, move || lit.update(|on| *on = !*on))));
        }
    });

    // While it has the keyboard, keys that the computer view would take are for the shell.
    let was = Rc::new(Cell::new(false));
    let (own, before) = (screen.clone(), was.clone());
    effect(move || {
        let on = has.get();
        if before.replace(on) == on {
            return;
        }
        untrack(|| {
            app.capture_computer_keys(on);
            if own.mode().contains(TermMode::FOCUS_IN_OUT) {
                own.tell(if on { "\x1b[I" } else { "\x1b[O" });
            }
            if !on && let Some(window) = cells.window() {
                request(Request::Ime(window, None));
            }
        });
    });
    on_cleanup(move || {
        if was.replace(false) {
            app.capture_computer_keys(false);
        }
    });
    // Input methods show their candidates at the cursor.
    let own = screen.clone();
    let caret = memo(move || {
        changed.get();
        let (wide, point) = (wide.get(), own.term.borrow().grid().cursor.point);
        let (x, y) = (point.column.0 as f32 * wide, point.line.0 as f32 * HIGH);
        has.get().then_some([x, y, wide, HIGH])
    });
    effect(move || {
        let Some([x, y, w, h]) = caret.get() else { return };
        untrack(|| {
            let (Some(window), at) = (cells.window(), cells.bounds()) else { return };
            request(Request::Ime(window, Some([at.x + x, at.y + y, w, h])));
        });
    });

    pointer(app, &screen, cells, wide, link);
    let own = screen.clone();
    cells.on_key(move |key| {
        if !key.down {
            return true;
        }
        if key.mods.shift && key.key == Key::Escape {
            controls();
            return true;
        }
        press(&own, cells, key);
        true
    });
    let own = screen.clone();
    let all = col().fill().children([cells, slider(own, cells)]);
    View { all, cells }
}

fn press(screen: &Rc<Screen>, cells: El, key: &KeyEvent) {
    let m = key.mods;
    // Copying and pasting is for the hands on the keyboard alone.
    let clipboard = match key.key {
        Key::Char(letter) if m.meta || m.ctrl && m.shift => Some(letter.to_ascii_lowercase()),
        Key::Insert if m.shift && !m.ctrl => Some('v'),
        Key::Insert if m.ctrl && !m.shift => Some('c'),
        _ => None,
    };
    match clipboard {
        Some('v') => return paste(screen, cells),
        Some('c') => {
            if let Some(text) = screen.selected() {
                request(Request::CopyText(text));
            }
            return;
        }
        _ => {}
    }
    match keys::press(key, screen.mode()) {
        Pressed::Send(text) => screen.input(&text),
        Pressed::PageUp => screen.scroll_page(true),
        Pressed::PageDown => screen.scroll_page(false),
        Pressed::SelectAll => screen.select_all(),
        Pressed::Nothing => {}
    }
}

fn paste(screen: &Rc<Screen>, cells: El) {
    if let Some(window) = cells.window().filter(|_| screen.listens()) {
        request(Request::PasteText(window));
    }
}

fn pointer(app: App, screen: &Rc<Screen>, cells: El, wide: Signal<f32>, link: Signal<Option<String>>) {
    /// What the button that is down does.
    #[derive(Clone, Copy, PartialEq)]
    enum Held {
        /// The program hears of it.
        Told(PointerButton),
        Selects,
    }
    let held = Rc::new(Cell::new(None::<Held>));
    let last = Cell::new((usize::MAX, 0));
    let pointer = Rc::new(Cell::new((0.0f32, 0.0f32)));
    let (rolled, at_pointer) = (Cell::new(0.0f32), pointer.clone());
    let own = screen.clone();
    cells.on_scroll(move |_, dy| {
        let mode = own.mode();
        let rest = rolled.get() + dy;
        let lines = (rest / HIGH).trunc();
        rolled.set(rest - lines * HIGH);
        let (x, y) = at_pointer.get();
        if mode.intersects(TermMode::MOUSE_MODE) {
            if lines != 0.0 {
                let (cols, rows) = own.size();
                let (col, row) = (((x / wide.peek()) as usize).min(cols - 1), ((y / HIGH) as usize).min(rows - 1));
                if let Some(report) = keys::mouse(Mouse::Wheel { up: lines < 0.0 }, col, row, Mods::default(), mode) {
                    tell(&own, report);
                }
            }
        } else if mode.contains(TermMode::ALT_SCREEN) {
            // There is nothing above this screen: the program scrolls, as if by its arrow keys.
            let key = if mode.contains(TermMode::APP_CURSOR) { "\x1bO" } else { "\x1b[" };
            let one = format!("{key}{}", if lines < 0.0 { 'A' } else { 'B' });
            if own.listens() {
                own.tell(&one.repeat(lines.abs() as usize));
            }
        } else {
            own.scroll(-lines as i32);
        }
        true
    });

    let (own, drift) = (screen.clone(), Rc::new(RefCell::new(None::<Timer>)));
    cells.on_event(move |event| {
        let (cols, rows) = own.size();
        let of = |at: &PointerEvent| (at.x / wide.peek(), at.y / HIGH);
        let cell = |at: &PointerEvent| {
            let (col, row) = of(at);
            ((col.max(0.0) as usize).min(cols - 1), (row.max(0.0) as usize).min(rows - 1))
        };
        let report = |what: Mouse, at: &PointerEvent| {
            let (col, row) = cell(at);
            keys::mouse(what, col, row, at.mods, own.mode()).map(|report| tell(&own, report)).is_some()
        };
        match event {
            Event::Down(at) => {
                pointer.set((at.x, at.y));
                cells.focus();
                last.set(cell(at));
                // Shift selects even where the program has the mouse.
                if !at.mods.shift && own.mode().intersects(TermMode::MOUSE_MODE) {
                    if report(Mouse::Down(at.button), at) {
                        held.set(Some(Held::Told(at.button)));
                    }
                    return true;
                }
                match at.button {
                    PointerButton::Left => {
                        let (col, row) = of(at);
                        let place = own.place(col, row);
                        if at.mods.shift && own.has_selection() {
                            own.select_to(place);
                        } else {
                            let kind = match at.clicks % 3 {
                                1 if at.mods.alt => SelectionType::Block,
                                1 => SelectionType::Simple,
                                2 => SelectionType::Semantic,
                                _ => SelectionType::Lines,
                            };
                            own.select(kind, place);
                        }
                        held.set(Some(Held::Selects));
                    }
                    PointerButton::Middle => {
                        if let Some(window) = cells.window().filter(|_| own.listens() && cfg!(target_os = "linux")) {
                            request(Request::PasteSelection(window));
                        }
                    }
                    PointerButton::Right => menu(&own, cells, at, link.peek()),
                    _ => return false,
                }
                true
            }
            Event::Move(at) => {
                pointer.set((at.x, at.y));
                match held.get() {
                    Some(Held::Selects) => {
                        let (col, row) = of(at);
                        own.select_to(own.place(col, row));
                        // Past an edge the lines follow, faster further out.
                        let past = if row < 0.0 { row.floor() } else if row >= rows as f32 { row.floor() - rows as f32 + 1.0 } else { 0.0 };
                        if let Some(old) = drift.take() {
                            old.stop();
                        }
                        if past != 0.0 && !own.mode().contains(TermMode::ALT_SCREEN) {
                            let own = own.clone();
                            let step = -(past.clamp(-15.0, 15.0)) as i32;
                            *drift.borrow_mut() = Some(every(Duration::from_millis(50), move || {
                                own.scroll(step);
                                own.select_to(own.place(col, row));
                            }));
                        }
                    }
                    other => {
                        if last.replace(cell(at)) != cell(at) {
                            let button = other.map(|held| if let Held::Told(button) = held { button } else { PointerButton::Left });
                            report(Mouse::Move(button), at);
                        }
                        let (col, row) = of(at);
                        let under = own.link(own.place(col, row).0).filter(|_| col < cols as f32 && row < rows as f32);
                        if link.peek() != under {
                            let taken = own.mode().intersects(TermMode::MOUSE_MODE);
                            cells.cursor(if under.is_some() { Cursor::Hand } else if taken { Cursor::Arrow } else { Cursor::Text });
                            link.set(under);
                        }
                    }
                }
                held.get().is_some()
            }
            Event::Up(at) => {
                if let Some(old) = drift.take() {
                    old.stop();
                }
                match held.take() {
                    Some(Held::Told(button)) => _ = report(Mouse::Up(button), at),
                    Some(Held::Selects) => match own.selected() {
                        // The middle button pastes it, on Linux.
                        Some(text) => request(Request::CopySelection(text)),
                        None => {
                            own.select_none();
                            let (col, row) = of(at);
                            if let Some(address) = own.link(own.place(col, row).0) {
                                screen::follow(app, &address);
                            }
                        }
                    },
                    None => {}
                }
                true
            }
            Event::Cancel => {
                if let Some(old) = drift.take() {
                    old.stop();
                }
                held.set(None);
                true
            }
            Event::Paste(text) => {
                own.input(&keys::pasted(text, own.mode()));
                true
            }
            Event::Ime(Ime::Preedit { text, .. }) => {
                if own.listens() {
                    cells.with_widget(|all: &mut Cells| {
                        all.composing.clone_from(text);
                        (Redo::Paint, ())
                    });
                }
                true
            }
            Event::Ime(Ime::Commit(text)) => {
                cells.with_widget(|all: &mut Cells| {
                    all.composing.clear();
                    (Redo::Paint, ())
                });
                own.input(text);
                true
            }
            _ => false,
        }
    });
}

/// A report of the mouse. The old way of saying it has bytes that aren't text from column 95 on, which xterm.js gave to nobody here.
fn tell(screen: &Screen, report: Vec<u8>) {
    if let Some(report) = String::from_utf8(report).ok().filter(|_| screen.listens()) {
        screen.tell(&report);
    }
}

fn menu(screen: &Rc<Screen>, cells: El, at: &PointerEvent, link: Option<String>) {
    let (text, own, all) = (screen.selected(), screen.clone(), screen.clone());
    let chosen = text.is_some();
    let copy = MenuItem::new("Copy", move || if let Some(text) = text.clone() { request(Request::CopyText(text)) }).disabled(!chosen);
    let paste = MenuItem::new("Paste", move || paste(&own, cells)).disabled(!screen.listens());
    let mut entries: Vec<Entry> = vec![copy.into(), paste.into(), MenuItem::new("Select all", move || all.select_all()).divided().into()];
    if let Some(link) = link.filter(|link| link.starts_with("https://") || link.starts_with("http://")) {
        entries.push(MenuItem::new("Copy Link", move || request(Request::CopyText(link.clone()))).divided().into());
    }
    Menu::new(At::Point(at.wx, at.wy), entries).open();
}

/// The bar at the right while the pointer is over the terminal or lines went by, when there are lines above.
fn slider(screen: Rc<Screen>, cells: El) -> El {
    let changed = screen.changed;
    let own = screen.clone();
    let room = cells.measured();
    let place = memo(move || {
        changed.get();
        let ((over, back), rows, high) = (own.back(), own.size().1, room.get().1);
        if over == 0 || high <= 0.0 {
            return None;
        }
        let all = (over + rows) as f32;
        let long = (high * rows as f32 / all).max(20.0).min(high);
        Some((long, (high - long) * (over - back) as f32 / over as f32))
    });
    let bar = col().w(BAR).pin(None, Some(0.0), Some(0.0), Some(0.0)).keep_focus().cursor(Cursor::Arrow).semantics(|s| s.hidden = true);
    let thumb = col().pin(Some(0.0), Some(0.0), Some(0.0), None);
    let (near, on, over) = (cells.hovered(), bar.hovered(), thumb.hovered());
    let (rolled, held, was) = (signal(false), signal(None::<f32>), Cell::new(None));
    let timer = Cell::new(None::<Timer>);
    effect(move || {
        let back = place.get();
        if was.replace(back) == back {
            return;
        }
        untrack(|| rolled.set(true));
        if let Some(old) = timer.replace(Some(after(Duration::from_millis(500), move || rolled.set(false)))) {
            old.stop();
        }
    });
    let seen = move || place.get().is_some() && (near.get() || on.get() || rolled.get() || held.get().is_some());
    let opacity = eased(move || if seen() { 1.0 } else { 0.0 }, 0.1, EASE);
    thumb.bg(move || fade(tokens().foreground, if held.get().is_some() { 0.5 } else if over.get() { 0.4 } else { 0.2 })).opacity(opacity);
    effect(move || {
        let (long, y) = place.get().unwrap_or_default();
        thumb.h(long).pin(Some(0.0), Some(y), Some(0.0), None);
    });
    let go = move |y: f32, grip: f32| {
        let (Some((long, _)), (over, back)) = (place.peek(), screen.back()) else { return };
        let part = ((y - grip) / (room.peek().1 - long).max(1.0)).clamp(0.0, 1.0);
        screen.scroll(over as i32 - (part * over as f32).round() as i32 - back as i32);
    };
    bar.child(thumb).on_event(move |event| match event {
        Event::Down(at) if at.button == PointerButton::Left => {
            let Some((long, y)) = place.peek() else { return false };
            let grip = if (y..y + long).contains(&at.y) { at.y - y } else { long / 2.0 };
            held.set(Some(grip));
            go(at.y, grip);
            true
        }
        Event::Move(at) => held.peek().map(|grip| go(at.y, grip)).is_some(),
        Event::Up(_) | Event::Cancel => {
            held.set(None);
            true
        }
        _ => false,
    })
}

/// What ended a shell, in words.
fn ended(end: &ShellEnd) -> String {
    match end {
        ShellEnd::Failed(why) => why.clone(),
        ShellEnd::Exited(0.0) => "Shell exited".to_owned(),
        ShellEnd::Exited(code) => format!("Shell exited with code {code}"),
    }
}

impl PartialEq for View {
    fn eq(&self, other: &Self) -> bool {
        self.cells == other.cells
    }
}

/// A shell on screen, and a way to begin anew once it has ended.
#[derive(Clone, Copy)]
struct Running {
    shell: Signal<Option<Shell>>,
    shown: Signal<Option<El>>,
    again: Signal<u64>,
    /// Asks for the keyboard as soon as the shell runs.
    wants: Signal<bool>,
}

impl Running {
    fn new(shell: Option<Shell>, wants: bool) -> Running {
        let running = Running { shell: signal(shell), shown: signal(None), again: signal(0), wants: signal(wants) };
        effect(move || {
            if running.opened().is_some() && running.end().is_none() && running.wants.get() {
                untrack(|| {
                    running.wants.set(false);
                    running.focus();
                });
            }
        });
        running
    }
    /// The terminal. `open` starts a shell in it once it has a size; `controls` is where Shift+Escape leads.
    fn port(self, app: App, look: Look, name: String, controls: Signal<Option<El>>, open: impl Fn(u16, u16, ShellWrite) -> Option<Shell> + 'static) -> El {
        let open = Rc::new(open);
        col().grow().dynamic(move || {
            let turn = self.again.get();
            let (open, name) = (open.clone(), name.clone());
            untrack(|| {
                let kept = self.shell.peek().filter(|_| turn == 0);
                let screen = kept.as_ref().and_then(Screen::of).unwrap_or_else(|| Screen::new(look));
                let (own, begun) = (screen.clone(), Cell::new(kept.is_some()));
                let sized = move |_, _| {
                    if !begun.replace(true) {
                        self.shell.set(own.start(|cols, rows, write| open(cols, rows, write)));
                    }
                };
                let out = move || if let Some(controls) = controls.peek() { _ = controls.focus() };
                let view = view(app, screen, name, out, sized);
                self.shown.set(Some(view.cells));
                vec![view.all]
            })
        })
    }
    /// The shell's name and folder, while and after it runs.
    fn opened(self) -> Option<(String, String)> {
        self.shell.get().and_then(|shell| shell.opened()).map(|opened| (opened.shell, opened.cwd))
    }
    fn end(self) -> Option<ShellEnd> {
        self.shell.get().and_then(|shell| shell.end())
    }
    fn failed(self) -> bool {
        matches!(self.end(), Some(ShellEnd::Failed(_)))
    }
    fn focus(self) {
        if let Some(cells) = self.shown.peek() {
            cells.focus();
        }
    }
    fn clear(self) {
        if let Some(screen) = self.shell.peek().as_ref().and_then(Screen::of) {
            screen.clear();
        }
        self.focus();
    }
    fn retry(self) {
        self.shell.set(None);
        self.wants.set(true);
        self.again.update(|n| *n += 1);
    }
    /// "Retry" after an error, or else "Restart".
    fn retry_button(self) -> Button {
        let says = move || if self.failed() { "Retry".to_owned() } else { "Restart".to_owned() };
        Button::new(says).icon(icons::ROTATE_CCW, 14.0).on_click(move || self.retry())
    }
}

/// The terminal of the chat in front, for the Run tab of the side panel: fills it, above a bar that says what runs.
/// `autofocus` when the tab was opened just now, rather than shown again for another chat.
pub fn terminal(app: App, autofocus: bool) -> El {
    let wants = Rc::new(Cell::new(autofocus));
    // One shell for each chat and folder.
    let of = memo(move || {
        let tab = app.active_tab.get()?;
        let folder = app.active_target().map(|target| klein_app::run_folder(&target, &tab));
        Some((tab.id.clone(), folder))
    });
    col().fill().dynamic(move || {
        let Some((tab, _)) = of.get() else { return Vec::new() };
        let wants = wants.replace(false);
        untrack(|| vec![panel(app, tab, wants)])
    })
}

fn panel(app: App, tab: String, wants: bool) -> El {
    let running = Running::new(app.shell(&tab), wants);
    let clear = signal(None::<El>);
    let port = running.port(app, Look::Panel, "Terminal".to_owned(), clear, move |cols, rows, write| app.open_shell(&tab, cols, rows, write));
    // A press beside the letters is one for the terminal.
    let port = col().grow().min_h(64.0).pad_each(PANEL_X, 8.0, 2.0, 4.0).child(port).on_event(move |event| {
        let beside = matches!(event, Event::Down(_));
        if beside {
            running.focus();
        }
        beside
    });

    let failed = memo(move || running.failed());
    let says = move || match running.end() {
        Some(end) => ended(&end),
        None => running.opened().map_or("Connecting\u{2026}".to_owned(), |(shell, _)| shell),
    };
    let says = memo(says);
    let status = col().grow().min_w(0.0).swap(failed, move |failed| {
        // An alert is read out at once, a status when there is time.
        let (role, say) = if failed { (Role::Alert, Say::Now) } else { (Role::Status, Say::Polite) };
        let line = words(says, Type::new(size::TEXT_META, 20.0).body()).color(move || if failed { tokens().rose } else { tokens().muted }).selectable();
        col().role(role).live(say).child(line).title(move || running.opened().map(|(_, folder)| folder).unwrap_or_default())
    });
    let tool = |name: &'static str, glyph: icons::Icon| IconButton::painted(name, move |ink| icon(glyph, 14.0).color(ink)).size(Size::Sm);
    let eraser = tool("Clear terminal", icons::ERASER).on_click(move || running.clear()).el();
    clear.set(Some(eraser));
    let (gone, here) = (memo(move || running.end().is_some()), memo(move || app.active_target().is_some()));
    let outside = move || tool("Open in external terminal", icons::EXTERNAL_LINK).on_click(move || app.open_external_terminal()).el();
    let line = col().h(1.0).pin(Some(0.0), Some(0.0), Some(0.0), None).bg(|| tokens().hairline);
    let bar = row().shrink(0.0).align(Align::Center).gap(6.0).pad_each(PANEL_X, 5.0, 8.0, 4.0);
    let bar = bar.children([line, icon(icons::SQUARE_TERMINAL, 14.0).color(|| tokens().muted).shrink(0.0), status]);
    let bar = bar.child_if(gone, move || running.retry_button().size(Size::Sm).el()).child(eraser).child_if(here, outside);
    col().fill().children([port, bar])
}

/// A shell on a computer, in the place of the list on the Machines page. It ends when it is closed or the page is left.
/// `expanded` is for the page, which makes room for it.
pub fn machine_terminal(app: App, connection: &str, label: &str, expanded: Signal<bool>, close: impl Fn() + 'static) -> El {
    let running = Running::new(None, true);
    let clear = signal(None::<El>);
    let (own, name) = (connection.to_owned(), format!("Terminal on {label}"));
    let open: Rc<dyn Fn(u16, u16, ShellWrite) -> Option<Shell>> = Rc::new(move |cols, rows, write| Some(app.open_machine_shell(&own, cols, rows, write)));
    on_cleanup(move || {
        if let Some(shell) = running.shell.peek() {
            shell.close();
        }
    });
    let wide = window_size(this_window());
    let small = memo(move || wide.get().0 <= 620.0);
    let low = memo(move || wide.get().1 <= 420.0);
    let roomy = memo(move || wide.get().0 > 365.0);
    let gone = memo(move || running.end().is_some());
    let failed = memo(move || running.failed());
    let unavailable = memo(move || gone.get() && running.opened().is_none());
    effect(move || if failed.get() { expanded.set(false) });

    let strong = || Type::UI.weight(size::MEDIUM);
    let title = words(label.to_owned(), Type::new(size::TEXT_TITLE, 20.0).body().weight(size::MEDIUM)).color(|| tokens().foreground);
    let shell = move || {
        let says = move || match running.opened() {
            Some((shell, _)) => shell,
            None if unavailable.get() => String::new(),
            None => "Connecting\u{2026}".to_owned(),
        };
        let shell = words(says, Type::new(size::TEXT_META, 20.0).body().mono()).color(|| tokens().muted).one_line().ellipsis(Ellipsis::End).shrink(1.0).min_w(0.0);
        effect(move || _ = shell.max_w(if small.get() { 64.0 } else { f32::INFINITY }));
        shell.pad_each(2.0, 0.0, 0.0, 0.0).title(move || running.opened().map(|(_, folder)| folder).unwrap_or_default())
    };
    let tool = |name: &'static str, glyph: icons::Icon, size: f32| IconButton::painted(name, move |ink| icon(glyph, size).color(ink));
    let controls = move || {
        let eraser = tool("Clear terminal", icons::ERASER, 16.0).on_click(move || running.clear()).el();
        clear.set(Some(eraser));
        let name = move || if expanded.get() { "Restore terminal size".to_owned() } else { "Expand terminal".to_owned() };
        let glyph = move |ink: klein_kit::Ink| row().swap(expanded, move |on| icon(if on { icons::MINIMIZE2 } else { icons::MAXIMIZE2 }, 16.0).color(ink));
        let grow = IconButton::painted(name, glyph).on_click(move || {
            expanded.update(|on| *on = !*on);
            running.focus();
        });
        vec![eraser, grow.el()]
    };
    let available = memo(move || !unavailable.get());
    let bar = row().wrap().align(Align::Center).gap(6.0).children([title.pad_each(0.0, 0.0, 8.0, 0.0)]).child_if(roomy, shell).child(col().grow());
    let bar = bar.child(row().gap(6.0).align(Align::Center).dynamic(move || if available.get() { untrack(controls) } else { Vec::new() }));
    let bar = bar.child(tool("Close terminal", icons::SQUARE, 14.0).on_click(close).el());
    effect(move || _ = bar.gap(if small.get() { 4.0 } else { 6.0 }));

    let console = move || {
        let (open, name) = (open.clone(), name.clone());
        let on = memo(move || running.shown.get().is_some_and(|cells| cells.focused().get()));
        let edge = fading(move || if on.get() { tokens().exact.foreground.mix(0.34, tokens().exact.shade).into() } else { tokens().border });
        let console = col().grow().radius(12.0).clip().bg(rgb(0x0C0C0D)).border(1.0, edge);
        effect(move || {
            let (left, top, right, bottom) = if small.get() { (10.0, 10.0, 2.0, 6.0) } else { (14.0, 13.0, 4.0, 9.0) };
            // The border is a pixel of its own in CSS.
            console.pad_each(left + 1.0, top + 1.0, right + 1.0, bottom + 1.0).min_h((wide.get().1 * 0.38).clamp(116.0, 244.0));
        });
        console.child(running.port(app, Look::Machine, name, clear, move |cols, rows, write| open(cols, rows, write)))
    };

    let place = if connection == LOCAL_CONNECTION_ID { "this computer".to_owned() } else { label.to_owned() };
    let over = move || {
        let says = match running.shell.peek().and_then(|shell| untrack(|| shell.end())) {
            Some(ShellEnd::Failed(why)) => {
                let what = if unavailable.peek() { "Can\u{2019}t open a terminal on" } else { "Terminal disconnected from" };
                let head = words(format!("{what} {place}"), strong()).color(|| tokens().foreground);
                let why = words(why, Type::new(size::TEXT_UI, size::TEXT_UI * 1.55).body()).color(|| tokens().muted).selectable();
                col().gap(4.0).role(Role::Alert).live(Say::Now).min_w(270.0).children([head, why])
            }
            Some(end) => col().role(Role::Status).live(Say::Polite).child(words(ended(&end), Type::UI).color(|| tokens().foreground)),
            None => col(),
        };
        row().wrap().align(Align::Center).gap(10.0).children([says.grow().shrink(1.0), running.retry_button().variant(Variant::Primary).el()])
    };
    let hint = move || {
        let kind = Type::new(if low.get() { size::TEXT_MICRO } else { size::TEXT_META }, 20.0).body();
        let say = |text: &str| words(text.to_owned(), kind).color(|| tokens().muted).shrink(1.0);
        let parts = [say("The shell ends when you close it or leave this page."), say("Shift Esc to focus controls")];
        vec![row().wrap().align(Align::Center).justify(Justify::Between).gap(6.0).children(parts)]
    };
    let over = Rc::new(over);
    let foot = col().shrink(0.0).dynamic(move || if gone.get() { vec![untrack(|| over())] } else { hint() });
    let all = col().fill().min_w(0.0).children([bar.shrink(0.0)]).child_if(available, console).child(foot);
    effect(move || _ = all.gap(if low.get() { 8.0 } else { 12.0 }));
    all
}
