//! A shell on a computer, in the place of the list. It ends when it is closed or the page is left.

use crate::common::*;
use hayai::*;
use klein_app::{App, Shell, ShellEnd, ShellWrite};
use klein_kit::*;
use klein_look::{Type, icons, size, tokens, words};
use std::{cell::RefCell, rc::Rc};

/// What the letters are drawn by. It is somebody else's: see `draw_terminals_with`.
pub struct TerminalView {
    pub el: El,
    /// Shows what the shell printed.
    pub write: ShellWrite,
    /// Columns and rows, once they are known.
    pub size: Signal<Option<(u16, u16)>>,
    /// Whether it has the keyboard.
    pub focused: Signal<bool>,
    pub clear: Rc<dyn Fn()>,
    pub focus: Rc<dyn Fn()>,
}
/// What it is given.
pub struct TerminalPlace {
    pub label: String,
    /// What is typed. Nothing gets through before the shell runs or after it ended.
    pub input: Rc<dyn Fn(&str)>,
    /// Shift and Escape: the keyboard goes to the controls.
    pub leave: Rc<dyn Fn()>,
}
pub type DrawTerminal = Rc<dyn Fn(App, TerminalPlace) -> TerminalView>;

/// A paired computer's screen, in the place of the list.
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
/// Who draws the terminals of this page. Asked once, when the window starts.
pub fn draw_terminals_with(draw: impl Fn(App, TerminalPlace) -> TerminalView + 'static) {
    TERMINAL.set(Some(Rc::new(draw)));
}
/// Who shows the screens of other computers.
pub fn draw_screens_with(draw: impl Fn(App, ScreenPlace) -> El + 'static) {
    SCREEN.set(Some(Rc::new(draw)));
}
pub fn screen(app: App, place: ScreenPlace) -> Option<El> {
    SCREEN.with_borrow(Clone::clone).map(|draw| draw(app, place))
}

/// The ink of the line around what shows another computer. It is black in both themes.
pub fn console(typing: Signal<bool>) -> El {
    // `color-mix(in oklab, var(--action) 42%, #343842)`
    let line = move || if typing.get() { klein_look::mix(tokens().action, 0.42, rgb(0x343842)) } else { tokens().page_line };
    col().radius(12.0).clip().bg(rgb(0x0c0d10)).border(1.0, line).grow()
}

pub fn terminal(app: App, connection: &str, label: Signal<String>, expanded: Signal<bool>, close: impl Fn() + 'static) -> El {
    let attempt = signal(0u32);
    let connection = connection.to_owned();
    let close: Rc<dyn Fn()> = Rc::new(close);
    let narrow = narrower(620.0);
    let high = window_size(this_window());
    on_cleanup(move || expanded.set(false));
    col().grow().min_h(0.0).swap(attempt, move |_: u32| {
        let shell = signal(None::<Shell>);
        let end = memo(move || shell.with(|s| s.as_ref().and_then(Shell::end)));
        let opened = memo(move || shell.with(|s| s.as_ref().and_then(Shell::opened)));
        let unavailable = memo(move || end.with(Option::is_some) && opened.with(Option::is_none));
        effect(move || if end.with(|e| matches!(e, Some(ShellEnd::Failed(_)))) { expanded.set(false) });

        let clear_button = signal(None::<El>);
        let Some(draw) = TERMINAL.with_borrow(Clone::clone) else { return big_failure("This window has no terminal.") };
        let view = draw(app, TerminalPlace {
            label: untrack(|| format!("Terminal on {}", label.get())),
            input: Rc::new(move |s| if let Some(shell) = shell.peek() { shell.input(s) }),
            leave: Rc::new(move || if let Some(b) = clear_button.peek() { b.autofocus(); }),
        });
        let (at, write, grid) = (connection.clone(), view.write.clone(), view.size);
        effect(move || {
            let Some((cols, rows)) = grid.get() else { return };
            untrack(|| match shell.peek() {
                Some(s) => s.resize(cols, rows),
                None => shell.set(Some(app.open_machine_shell(&at, cols, rows, write.clone()))),
            });
        });
        on_cleanup(move || if let Some(s) = shell.peek() { s.close() });
        // It has the keyboard once it runs.
        let take = view.focus.clone();
        effect(move || if opened.with(Option::is_some) && end.with(Option::is_none) { untrack(|| take()) });
        let typing = view.focused;
        effect(move || app.capture_computer_keys(typing.get()));
        on_cleanup(move || app.capture_computer_keys(false));

        let name = words(label, Type::new(size::TEXT_TITLE, 20.0).weight(570.0)).color(foreground).shrink(0.0);
        let which = words(move || opened.with(|o| o.as_ref().map(|o| o.shell.clone())).unwrap_or_else(|| if unavailable.get() { String::new() } else { "Connecting…".into() }), Type::new(size::TEXT_META, 20.0).mono())
            .color(muted).one_line().min_w(0.0);
        Tip::title(which, move || opened.with(|o| o.as_ref().map(|o| o.cwd.clone())).unwrap_or_default());
        effect(move || _ = which.max_w(if narrow.get() { 64.0 } else { 100_000.0 }));
        let bar = row().wrap().align(Align::Center);
        effect(move || _ = bar.gap(if narrow.get() { 4.0 } else { 6.0 }));
        bar.child(name.pad_each(0.0, 0.0, 8.0, 0.0)).child(col().pad_each(2.0, 0.0, 0.0, 0.0).min_w(0.0).grow().child(which));
        let (wipe, take) = (view.clear.clone(), view.focus.clone());
        let again = view.focus.clone();
        bar.child_if(move || !unavailable.get(), move || {
            let (wipe, take, again) = (wipe.clone(), take.clone(), again.clone());
            let clear = IconButton::painted("Clear terminal", |ink| klein_look::icon(icons::ERASER, 16.0).color(ink)).on_click(move || {
                wipe();
                take();
            }).el();
            clear_button.set(Some(clear));
            on_cleanup(move || clear_button.set(None));
            row().align(Align::Center).gap(if narrow.peek() { 4.0 } else { 6.0 }).children([clear, expand_button(expanded, "terminal", move || again())])
        });
        let shut = close.clone();
        bar.child(IconButton::painted("Close terminal", |ink| klein_look::icon(icons::SQUARE, 14.0).color(ink)).on_click(move || shut()).el());

        let inside = view.el;
        let frame = console(typing).child(col().grow().child(inside)).visible(move || !unavailable.get());
        effect(move || {
            _ = if narrow.get() { inside.pad_each(10.0, 10.0, 2.0, 6.0) } else { inside.pad_each(14.0, 13.0, 4.0, 9.0) };
            _ = frame.min_h((high.get().1 * 0.38).clamp(116.0, 244.0));
        });
        let low = memo(move || high.get().1 <= 420.0);
        let all = col().grow().min_h(0.0).children([bar, frame]);
        effect(move || _ = all.gap(if low.get() { 8.0 } else { 12.0 }));
        let at = connection.clone();
        // Once it ended, that stays as it is.
        all.swap(memo(move || end.with(Option::is_some)), move |over| {
            let Some(end) = end.peek().filter(|_| over) else {
                let set = move || Type::new(if low.get() { size::TEXT_MICRO } else { size::TEXT_META }, 20.0);
                let line = words("The shell ends when you close it or leave this page.", Type::META).color(muted);
                let bold = |s: &str| (s.to_owned(), true);
                let keys = [bold("Shift"), (" ".into(), false), bold("Esc"), (" to focus controls".into(), false)];
                let way = rich(move || keys.iter().fold(Rich::new(), |r, (s, b)| if *b { r.span(s, SpanStyle { color: Some(muted()), ..set().weight(540.0).span() }) } else { r.text(s) })).color(muted);
                {
                    use klein_look::Typed;
                    line.typed(set);
                    way.typed(set);
                }
                return row().wrap().align(Align::Center).justify(Justify::Between).gap(6.0).children([line, way]);
            };
            let failed = matches!(end, ShellEnd::Failed(_));
            let said = match end {
                ShellEnd::Failed(why) => {
                    let here = if at == "local" { "this computer".to_owned() } else { untrack(|| label.get()) };
                    let what = if unavailable.peek() { "Can’t open a terminal on " } else { "Terminal disconnected from " };
                    col().gap(4.0).min_w(270.0).role(Role::Alert).children([
                        words(format!("{what}{here}"), Type::UI.weight(560.0)).color(foreground),
                        words(why, Type::new(size::TEXT_UI, size::TEXT_UI * 1.55).body()).color(muted).selectable().focus_ring(false),
                    ])
                }
                ShellEnd::Exited(code) => words(if code == 0.0 { "Shell exited".to_owned() } else { format!("Shell exited with code {}", klein_model::js::number(code)) }, Type::UI).color(foreground).role(Role::Status).live(Say::Polite),
            };
            let again = Button::new(if failed { "Retry" } else { "Restart" }).variant(Variant::Primary).icon(icons::ROTATE_CCW, 14.0).on_click(move || attempt.update(|n| *n += 1)).el();
            row().wrap().align(Align::Center).gap(10.0).children([said.grow(), again])
        })
    })
}

/// Makes it as large as the dialog, or not.
pub fn expand_button(expanded: Signal<bool>, what: &'static str, after: impl Fn() + 'static) -> El {
    IconButton::painted(move || if expanded.get() { format!("Restore {what} size") } else { format!("Expand {what}") }, move |ink| {
        col().size(16.0, 16.0).swap(expanded, move |on| klein_look::icon(if on { icons::MINIMIZE2 } else { icons::MAXIMIZE2 }, 16.0).color(ink))
    }).on_click(move || {
        expanded.update(|e| *e = !*e);
        after();
    }).el()
}
