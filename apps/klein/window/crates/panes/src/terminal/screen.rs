//! What a shell printed: the cells, the lines above them and what is selected. It goes on while nothing shows it.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::{Duration, Instant};

use alacritty_terminal::event::{Event as Heard, EventListener};
use alacritty_terminal::grid::{Dimensions, Scroll};
use alacritty_terminal::index::{Column, Line, Point, Side};
use alacritty_terminal::selection::{Selection, SelectionType};
use alacritty_terminal::term::{Config, Osc52, Term, TermMode};
use alacritty_terminal::vte::ansi::{CursorShape, CursorStyle, NamedColor, Processor, Rgb};
use hayai::*;
use klein_app::{App, Confirm, Shell, ShellWrite};
use klein_look::tokens;

/// Lines above the screen that are kept.
const KEPT: usize = 5000;
/// A row's height, in logical pixels: 1.25 of the letters' box of 17.
pub const HIGH: f32 = 21.0;

/// The colours of it.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Look {
    /// In the side panel: those of the theme.
    Panel,
    /// On the page of a computer: always dark.
    Machine,
}

/// The sixteen, and the rest.
#[derive(Clone, Copy, PartialEq)]
pub struct Palette {
    pub sixteen: [Color; 16],
    pub text: Color,
    pub ground: Color,
    pub cursor: Color,
    /// A letter under the cursor.
    pub under: Color,
    pub selected: Color,
}

impl Look {
    /// Follows the theme when asked for in an effect.
    pub fn palette(self) -> Palette {
        match self {
            Look::Machine => Palette {
                sixteen: [
                    0x292C33, 0xFF858A, 0x7BDDA0, 0xEECB78, 0x85B2FF, 0xC69BFF, 0x76D8EB, 0xDCE0EA, 0x8F96A5, 0xFFA8AB, 0x99E7B7, 0xFFE096, 0xA5C6FF, 0xDBBBFF,
                    0x97E9F9, 0xFFFFFF,
                ]
                .map(rgb),
                text: rgb(0xE6E9EF),
                ground: rgb(0x0C0D10),
                cursor: rgb(0xF0F3FA),
                under: rgb(0x121318),
                selected: rgb(0x34599E),
            },
            Look::Panel => {
                let t = tokens();
                let six = [t.rose, t.green, t.amber, t.blue, t.violet, t.teal];
                let mut sixteen = [rgb(0x2E3436); 16];
                sixteen[1..7].copy_from_slice(&six);
                sixteen[7] = rgb(0xD3D7CF);
                sixteen[8] = t.muted;
                sixteen[9..15].copy_from_slice(&six);
                sixteen[15] = rgb(0xEEEEEC);
                Palette { sixteen, text: t.foreground, ground: t.background, cursor: t.foreground, under: t.background, selected: t.accent.a(f32::from(0x66u8) / 255.0) }
            }
        }
    }
}

impl Palette {
    /// One of the 256.
    pub fn number(&self, at: u8) -> Color {
        match at {
            0..16 => self.sixteen[usize::from(at)],
            16..232 => {
                let (at, step) = (at - 16, |part: u8| if part == 0 { 0 } else { 55 + 40 * u32::from(part) });
                rgb(step(at / 36) << 16 | step(at / 6 % 6) << 8 | step(at % 6))
            }
            _ => rgb((8 + 10 * (u32::from(at) - 232)) * 0x01_01_01),
        }
    }
}

/// What the cells have to say meanwhile: answers to the program, for the most part.
#[derive(Clone, Default)]
pub struct Outbox(Rc<RefCell<Vec<Heard>>>);

impl EventListener for Outbox {
    fn send_event(&self, event: Heard) {
        self.0.borrow_mut().push(event);
    }
}

#[derive(Clone, Copy)]
struct Size {
    cols: usize,
    rows: usize,
}

impl Dimensions for Size {
    fn total_lines(&self) -> usize {
        self.rows
    }
    fn screen_lines(&self) -> usize {
        self.rows
    }
    fn columns(&self) -> usize {
        self.cols
    }
}

pub struct Screen {
    pub look: Look,
    pub term: RefCell<Term<Outbox>>,
    reader: RefCell<Processor>,
    outbox: Outbox,
    shell: RefCell<Option<Shell>>,
    /// Goes up with everything that changes what is seen.
    pub changed: Signal<u64>,
    /// It has had the keyboard. Before that xterm.js shows no cursor.
    pub met: Cell<bool>,
    /// Goes up when the cursor has to be seen again.
    pub woken: Signal<u64>,
    /// Ends an update that a program began and left open.
    patience: Cell<Option<Timer>>,
    _owns: Scope,
}

impl Screen {
    pub fn new(look: Look) -> Rc<Screen> {
        let outbox = Outbox::default();
        let config = Config {
            scrolling_history: KEPT,
            // A program on another computer never gets at the clipboard of this one.
            osc52: Osc52::Disabled,
            default_cursor_style: CursorStyle { shape: CursorShape::Block, blinking: true },
            semantic_escape_chars: " ()[]{}',\"`".to_owned(),
            ..Config::default()
        };
        let ((changed, woken), owns) = scope(|| (signal(0), signal(0)));
        Rc::new(Screen {
            met: Cell::new(false),
            look,
            term: RefCell::new(Term::new(config, &Size { cols: 80, rows: 24 }, outbox.clone())),
            reader: RefCell::default(),
            outbox,
            shell: RefCell::default(),
            changed,
            woken,
            patience: Cell::new(None),
            _owns: owns,
        })
    }

    /// A shell that prints to it, begun by `open` with the size it has.
    pub fn start(self: &Rc<Self>, open: impl FnOnce(u16, u16, ShellWrite) -> Option<Shell>) -> Option<Shell> {
        let own = self.clone();
        let (cols, rows) = self.size();
        let write: ShellWrite = Rc::new(move |text: &str, done: Box<dyn FnOnce()>| {
            own.print(text);
            done();
        });
        let shell = open(cols as u16, rows as u16, write)?;
        shell.keep_screen(self.clone());
        *self.shell.borrow_mut() = Some(shell.clone());
        Some(shell)
    }
    /// The one `start` left with this shell.
    pub fn of(shell: &Shell) -> Option<Rc<Screen>> {
        shell.screen()?.downcast().ok()
    }

    pub fn size(&self) -> (usize, usize) {
        let term = self.term.borrow();
        (term.columns(), term.screen_lines())
    }
    pub fn resize(&self, cols: usize, rows: usize) {
        if self.size() != (cols, rows) {
            self.term.borrow_mut().resize(Size { cols, rows });
            self.touch();
        }
        if let Some(shell) = &*self.shell.borrow() {
            shell.resize(cols as u16, rows as u16);
        }
    }
    pub fn mode(&self) -> TermMode {
        *self.term.borrow().mode()
    }
    pub fn touch(&self) {
        self.changed.update(|n| *n = n.wrapping_add(1));
    }

    pub fn print(self: &Rc<Self>, text: &str) {
        self.reader.borrow_mut().advance(&mut *self.term.borrow_mut(), text.as_bytes());
        self.printed();
        let open = self.reader.borrow().sync_timeout().sync_timeout();
        let until = open.map(|end| {
            let own = Rc::downgrade(self);
            after(end.saturating_duration_since(Instant::now()).max(Duration::from_millis(1)), move || {
                if let Some(own) = own.upgrade() {
                    own.reader.borrow_mut().stop_sync(&mut *own.term.borrow_mut());
                    own.printed();
                }
            })
        });
        if let Some(before) = self.patience.replace(until) {
            before.stop();
        }
    }
    fn printed(&self) {
        let heard = self.outbox.0.take();
        for event in heard {
            match event {
                Heard::PtyWrite(text) => self.tell(&text),
                Heard::ColorRequest(index, answer) => {
                    let color = self.color(index);
                    let part = |shift: u32| (color.0 >> shift & 255) as u8;
                    self.tell(&answer(Rgb { r: part(0), g: part(8), b: part(16) }));
                }
                _ => {}
            }
        }
        self.touch();
        self.woken.update(|n| *n = n.wrapping_add(1));
    }
    /// A colour by alacritty's numbers: 256, text, ground and cursor.
    fn color(&self, index: usize) -> Color {
        if let Some(own) = self.term.borrow().colors()[index] {
            return rgb(u32::from(own.r) << 16 | u32::from(own.g) << 8 | u32::from(own.b));
        }
        let palette = untrack(|| self.look.palette());
        match index {
            0..256 => palette.number(index as u8),
            at if at == NamedColor::Background as usize => palette.ground,
            at if at == NamedColor::Cursor as usize => palette.cursor,
            _ => palette.text,
        }
    }
    /// To the program, without a hand on the keyboard.
    pub fn tell(&self, text: &str) {
        if let Some(shell) = &*self.shell.borrow() {
            shell.input(text);
        }
    }
    /// Whether what is typed goes anywhere.
    pub fn listens(&self) -> bool {
        self.shell.borrow().as_ref().is_some_and(|shell| untrack(|| shell.opened().is_some() && shell.end().is_none()))
    }
    /// Typed or pasted: that leads back to the newest lines, and nothing is selected any more.
    pub fn input(&self, text: &str) {
        if text.is_empty() || !self.listens() {
            return;
        }
        {
            let mut term = self.term.borrow_mut();
            term.selection = None;
            term.scroll_display(Scroll::Bottom);
        }
        self.touch();
        self.woken.update(|n| *n = n.wrapping_add(1));
        self.tell(text);
    }

    /// Lines over the ones on screen, and how many of them are scrolled back to.
    pub fn back(&self) -> (usize, usize) {
        let term = self.term.borrow();
        (term.grid().history_size(), term.grid().display_offset())
    }
    /// Up, or down below 0.
    pub fn scroll(&self, lines: i32) {
        let before = self.back().1;
        self.term.borrow_mut().scroll_display(Scroll::Delta(lines));
        if self.back().1 != before {
            self.touch();
        }
    }
    pub fn scroll_page(&self, up: bool) {
        let rows = self.size().1.max(2) as i32 - 1;
        self.scroll(if up { rows } else { -rows });
    }

    /// Leaves the line the cursor is in, at the top, and forgets the others.
    pub fn clear(&self) {
        {
            let mut term = self.term.borrow_mut();
            let (row, rows) = (term.grid().cursor.point.line, term.screen_lines() as i32);
            if term.grid().history_size() == 0 && row == Line(0) {
                return;
            }
            term.selection = None;
            term.scroll_display(Scroll::Bottom);
            let grid = term.grid_mut();
            if row > Line(0) {
                grid.scroll_up(&(Line(0)..Line(rows)), row.0 as usize);
            }
            grid.reset_region(Line(1)..);
            grid.clear_history();
            grid.cursor.point.line = Line(0);
        }
        self.touch();
    }

    /// The place under a row and column of the window, and which half of the cell.
    pub fn place(&self, col: f32, row: f32) -> (Point, Side) {
        let term = self.term.borrow();
        let (cols, rows) = (term.columns(), term.screen_lines());
        let side = if col >= cols as f32 || (col > 0.0 && col.fract() >= 0.5) { Side::Right } else { Side::Left };
        let line = (row.max(0.0) as usize).min(rows - 1) as i32 - term.grid().display_offset() as i32;
        (Point::new(Line(line), Column((col.max(0.0) as usize).min(cols - 1))), side)
    }
    pub fn select(&self, kind: SelectionType, at: (Point, Side)) {
        self.term.borrow_mut().selection = Some(Selection::new(kind, at.0, at.1));
        self.touch();
    }
    pub fn select_to(&self, at: (Point, Side)) {
        if let Some(selection) = &mut self.term.borrow_mut().selection {
            selection.update(at.0, at.1);
        }
        self.touch();
    }
    pub fn select_all(&self) {
        {
            let mut term = self.term.borrow_mut();
            let first = Point::new(Line(-(term.grid().history_size() as i32)), Column(0));
            let last = Point::new(Line(term.screen_lines() as i32 - 1), Column(term.columns() - 1));
            let mut all = Selection::new(SelectionType::Simple, first, Side::Left);
            all.update(last, Side::Right);
            term.selection = Some(all);
        }
        self.touch();
    }
    pub fn select_none(&self) {
        if self.term.borrow_mut().selection.take().is_some() {
            self.touch();
        }
    }
    pub fn has_selection(&self) -> bool {
        self.term.borrow().selection.is_some()
    }
    pub fn selected(&self) -> Option<String> {
        self.term.borrow().selection_to_string().filter(|text| !text.is_empty())
    }
    /// The address a program gave the text at this place.
    pub fn link(&self, at: Point) -> Option<String> {
        self.term.borrow().grid()[at].hyperlink().map(|link| link.uri().to_owned())
    }

    /// The lines on screen as words, and where the cursor stands in them.
    pub fn words(&self) -> (String, usize) {
        use alacritty_terminal::term::cell::Flags;
        let term = self.term.borrow();
        let (grid, back) = (term.grid(), term.grid().display_offset() as i32);
        let (mut text, mut caret) = (String::new(), 0);
        for row in 0..term.screen_lines() as i32 {
            let start = text.len();
            for col in 0..term.columns() {
                let cell = &grid[Line(row - back)][Column(col)];
                if grid.cursor.point == Point::new(Line(row - back), Column(col)) {
                    caret = text.len();
                }
                if !cell.flags.intersects(Flags::WIDE_CHAR_SPACER | Flags::LEADING_WIDE_CHAR_SPACER) {
                    text.push(cell.c);
                }
            }
            let end = (start + text[start..].trim_end().len()).max(if caret > start { caret } else { 0 });
            text.truncate(end);
            text.push('\n');
        }
        let end = text.trim_end().len().max(caret);
        text.truncate(end);
        (text, caret)
    }
}

/// Opens what a program linked to, after asking: the words may say something else than the address.
pub fn follow(app: App, address: &str) {
    if !(address.starts_with("https://") || address.starts_with("http://")) {
        return;
    }
    let (title, address) = (format!("Do you want to navigate to {address}?"), address.to_owned());
    app.confirm.set(Some(Confirm {
        confirm_label: "Open link".to_owned(),
        acknowledge: false,
        run: Rc::new(move |_| klein_kit::open_link(&address)),
        ..Confirm::notice(title, "This link could potentially be dangerous.")
    }));
}
