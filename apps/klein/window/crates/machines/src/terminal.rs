//! The terminal and the screen of a computer, in the place of the list. Another crate draws them: see `draw_terminals_with`.

use hayai::*;
use klein_app::App;
use std::{cell::RefCell, rc::Rc};

/// A shell on a computer. It ends when it is closed or the page is left.
pub struct TerminalPlace {
    pub computer: String,
    pub label: Signal<String>,
    /// Whether it takes the place of the title and the pages too.
    pub expanded: Signal<bool>,
    pub close: Rc<dyn Fn()>,
}
pub type DrawTerminal = Rc<dyn Fn(App, TerminalPlace) -> El>;

/// A paired computer's screen.
pub struct ScreenPlace {
    pub computer: String,
    pub label: Signal<String>,
    /// The step an agent handed over here: its id and why.
    pub handoff: Option<(String, String)>,
    /// Whether it takes the place of the title and the pages too.
    pub expanded: Signal<bool>,
    pub close: Rc<dyn Fn()>,
}
pub type DrawScreen = Rc<dyn Fn(App, ScreenPlace) -> El>;

thread_local! {
    static TERMINAL: RefCell<Option<DrawTerminal>> = const { RefCell::new(None) };
    static SCREEN: RefCell<Option<DrawScreen>> = const { RefCell::new(None) };
}
/// Who shows the terminals of this page. Asked once, when the window starts.
pub fn draw_terminals_with(draw: impl Fn(App, TerminalPlace) -> El + 'static) {
    TERMINAL.set(Some(Rc::new(draw)));
}
/// Who shows the screens of other computers.
pub fn draw_screens_with(draw: impl Fn(App, ScreenPlace) -> El + 'static) {
    SCREEN.set(Some(Rc::new(draw)));
}
pub fn terminal(app: App, place: TerminalPlace) -> Option<El> {
    TERMINAL.with_borrow(Clone::clone).map(|draw| draw(app, place))
}
pub fn screen(app: App, place: ScreenPlace) -> Option<El> {
    SCREEN.with_borrow(Clone::clone).map(|draw| draw(app, place))
}
