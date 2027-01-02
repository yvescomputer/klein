//! Menus: the list of actions a button or a right click opens.

use crate::{base::*, button::*, place::*, scroll::{Bar, scroller}, show::facts};
use hayai::*;
use klein_look::{Type, icons::{self, ActionIcon, action_icon}, motion::{Appear, FAST, Moves}, size, surface::menu_surface, tokens, words};
use std::{cell::Cell, rc::Rc};

/// Something a menu does, or a choice that is on or off.
#[derive(Clone)]
#[must_use]
pub struct MenuItem {
    label: String,
    danger: bool,
    divided: bool,
    disabled: bool,
    hint: Option<String>,
    content: Option<Build>,
    name: Option<String>,
    checked: Option<bool>,
    act: Act,
}
impl MenuItem {
    pub fn new(label: impl Into<String>, act: impl Fn() + 'static) -> MenuItem {
        MenuItem { label: label.into(), danger: false, divided: false, disabled: false, hint: None, content: None, name: None, checked: None, act: Rc::new(act) }
    }
    /// It destroys something.
    pub fn danger(self) -> MenuItem {
        MenuItem { danger: true, ..self }
    }
    /// Set off from those above by a rule.
    pub fn divided(self) -> MenuItem {
        MenuItem { divided: true, ..self }
    }
    pub fn disabled(self, disabled: bool) -> MenuItem {
        MenuItem { disabled, ..self }
    }
    /// A second, quieter line; says why something cannot be used.
    pub fn hint(self, hint: impl Into<String>) -> MenuItem {
        MenuItem { hint: Some(hint.into()), ..self }
    }
    /// Drawn in place of picture, label and hint.
    pub fn content(self, f: impl Fn() -> El + 'static) -> MenuItem {
        MenuItem { content: Some(Rc::new(f)), ..self }
    }
    /// What a screen reader says.
    pub fn name(self, name: impl Into<String>) -> MenuItem {
        MenuItem { name: Some(name.into()), ..self }
    }
    /// A choice: ticked while on.
    pub fn checked(self, on: bool) -> MenuItem {
        MenuItem { checked: Some(on), ..self }
    }
}

/// What a menu lists.
#[derive(Clone)]
pub enum Entry {
    Item(MenuItem),
    /// Names the items after it.
    Heading(String),
    Separator,
}
impl From<MenuItem> for Entry {
    fn from(i: MenuItem) -> Entry {
        Entry::Item(i)
    }
}

/// A colour to choose at the top of a menu.
#[derive(Clone)]
pub struct Swatch {
    pub name: String,
    pub color: Color,
    pub selected: bool,
    pub act: Act,
}

/// A menu, until it is opened. `Menu::new(At::Point(x, y), entries).open()`
#[derive(Clone)]
#[must_use]
pub struct Menu {
    at: At,
    entries: Vec<Entry>,
    swatches: Vec<Swatch>,
    keyboard: bool,
    name: String,
    width: Option<f32>,
    on_close: Act,
    keeps: Rc<dyn Fn() -> bool>,
}
impl Menu {
    /// At a point it opens there; of an element it opens below, their right edges in line.
    pub fn new(at: At, entries: impl IntoIterator<Item = Entry>) -> Menu {
        Menu { at, entries: entries.into_iter().collect(), swatches: vec![], keyboard: false, name: "Actions".into(), width: None, on_close: Rc::new(|| ()), keeps: Rc::new(|| false) }
    }
    /// Opened with the keyboard, or by a button: takes the keyboard and hands it back.
    pub fn keyboard(self, keyboard: bool) -> Menu {
        Menu { keyboard, ..self }
    }
    pub fn swatches(self, all: impl IntoIterator<Item = Swatch>) -> Menu {
        Menu { swatches: all.into_iter().collect(), ..self }
    }
    pub fn name(self, name: impl Into<String>) -> Menu {
        Menu { name: name.into(), ..self }
    }
    /// As wide as this, rather than as its items.
    pub fn width(self, width: f32) -> Menu {
        Menu { width: Some(width), ..self }
    }
    pub fn on_close(self, f: impl Fn() + 'static) -> Menu {
        Menu { on_close: Rc::new(f), ..self }
    }
    /// While true, a press outside leaves it open: on the button that closes it itself.
    pub fn keeps(self, f: impl Fn() -> bool + 'static) -> Menu {
        Menu { keeps: Rc::new(f), ..self }
    }

    pub fn open(self) -> Overlay {
        let Menu { at, entries, swatches, keyboard, name, width, on_close, keeps } = self;
        let me = Rc::new(Cell::new(None::<Overlay>));
        let p = Popover::new(at, move |r| if matches!(at, At::El(_)) { r.under_end() } else { r.at_point() }).keeps(move || keeps()).on_close(move || on_close());
        let p = if keyboard { p } else { p.no_focus() };
        let own = me.clone();
        let o = p.open(move |window| {
            let close: Act = Rc::new(move || if let Some(o) = own.get() { o.close() });
            let panel = panel(&name, entries, swatches, keyboard, close, window);
            if let Some(w) = width {
                panel.w(w);
            }
            panel
        });
        me.set(Some(o));
        o
    }
}

fn panel(name: &str, entries: Vec<Entry>, swatches: Vec<Swatch>, keyboard: bool, close: Act, window: Signal<(f32, f32)>) -> El {
    let last = Rc::new(Cell::new(None));
    // The row that is lit. It is the one with the keyboard, also when the pointer gave it that.
    let list = col().pad(size::MENU_PAD, size::MENU_PAD).come_into_focus(Appear::Pop, FAST);
    let mut rows: Vec<El> = vec![];
    if !swatches.is_empty() {
        let line = row().gap(8.0).pad_each(10.0, 6.0, 10.0, 10.0).role(Role::Group).label("Project color");
        for s in swatches {
            let (act, close) = (s.act, close.clone());
            let e = item_button(Kind::Tile, false, move || { close(); act() }, |_| vec![]);
            e.size(15.0, 15.0).radius(7.5).bg(s.color).role(Role::MenuItem).label(s.name).checked(s.selected);
            if s.selected {
                e.shadows(|| {
                    let ring = |color, spread| Shadow { color, x: 0.0, y: 0.0, blur: 0.0, spread };
                    klein_look::surface::stack(&[ring(tokens().popover, 2.0), ring(tokens().foreground, 3.5)])
                });
            }
            line.child(e);
        }
        list.child(line);
    }
    // Labels start on one line: once one item has a picture, the others keep its room.
    let pictured = entries.iter().any(|e| matches!(e, Entry::Item(i) if action_icon(&i.label).is_some()));
    for (i, entry) in entries.into_iter().enumerate() {
        match entry {
            Entry::Separator => _ = list.child(separator()),
            Entry::Heading(h) => _ = list.child(heading(h)),
            Entry::Item(item) => {
                if item.divided && i > 0 {
                    list.child(separator());
                }
                let e = menu_row(item, pictured, close.clone());
                let usable = e.1;
                let e = e.0;
                if usable {
                    on_real_move(e, last.clone(), move || if !e.is_focused() { _ = e.focus() });
                    rows.push(e);
                }
                list.child(e);
            }
        }
    }
    if keyboard && let Some(first) = rows.first() {
        first.focus();
    }
    let s = scroller(list, Bar::MENU);
    let e = menu_surface().child(s.el).appear_sharp(Appear::Pop, FAST).min_w(200.0);
    effect(move || {
        let (w, h) = window.get();
        if h > 0.0 {
            e.max_w(w - 16.0).max_h(h - 16.0).min_w((w - 16.0).min(200.0));
            s.el.max_h(h - 16.0);
        }
    });
    let out = close.clone();
    e.role(Role::Menu).label(name).focusable().focus_ring(false).skip_tab().arrow_keys(Arrows::Any).on_key(move |k| {
        if !k.down {
            return false;
        }
        match k.key {
            // The keyboard goes back to where it was, and not on from there. Escape is taken here because `keeps` would hold the
            // menu open for it, too, while the pointer rests on the button that opened it.
            Key::Tab | Key::Escape => {
                out();
                true
            }
            // Letters do not jump to a row here, as they would in a menu of Hayai's.
            Key::Char(_) => plain(k),
            _ => false,
        }
    })
}

/// A rule between groups.
pub fn separator() -> El {
    col().pad(10.0, 6.0).child(col().h(1.0).bg(|| tokens().hairline)).role(Role::Separator)
}
/// Names the rows after it.
pub fn heading(s: impl Into<String>) -> El {
    col().pad_each(10.0, 8.0, 10.0, 4.0).child(words(s.into(), Type::new(size::TEXT_META, 20.0)).color(|| tokens().muted))
}

fn menu_row(item: MenuItem, pictured: bool, close: Act) -> (El, bool) {
    let MenuItem { label, danger, disabled, hint, content, name, checked, act, .. } = item;
    let hinted = hint.is_some();
    let e = row().align(Align::Center).gap(10.0).min_h(size::ITEM_HEIGHT).pad(10.0, 6.0).radius(size::MENU_ROW_RADIUS);
    let feel = Feel::of(e, signal(disabled));
    let focus = e.focused();
    e.bg(move || if focus.get() || feel.hover() { tokens().row_highlight } else { Color::CLEAR });
    let ink = move || {
        let t = tokens();
        if disabled && hinted { t.muted } else if danger { t.danger } else { t.foreground }
    };
    if disabled && !hinted {
        e.opacity(size::DISABLED_OPACITY);
    }
    let alone = content.is_none() && !hinted && action_icon(&label).is_none();
    let mut said = name.or(hint.as_ref().map(|h| format!("{label} {h}")));
    if let Some(f) = content {
        e.child(f());
    } else {
        let icon_ink = move || if danger && !(disabled && hinted) { tokens().danger } else { tokens().muted };
        // On the first line, where there are two.
        let placed = |i: El| col().pad_each(0.0, if hinted { 2.0 } else { 0.0 }, 0.0, 0.0).shrink(0.0).child(i);
        match action_icon(&label) {
            Some(i @ ActionIcon::Icon(_)) => _ = e.child(placed(i.el(16.0).color(icon_ink))),
            Some(i) => _ = e.child(placed(i.el(16.0))),
            None if pictured => _ = e.child(col().size(16.0, 1.0).shrink(0.0)),
            None => {}
        }
        let text = words(label, Type::new(size::TEXT_UI, 20.0)).color(ink);
        match hint {
            Some(h) => _ = e.align(Align::Start).pad_each(10.0, 6.0, 34.0, 6.0).child(col().children([text, facts(h, Type::new(size::TEXT_META, 18.0), || tokens().muted).max_w(280.0)])),
            None => _ = e.child(text.grow()),
        }
    }
    if checked == Some(true) {
        // Alone beside plain words it counts as the picture of the row, and those are quiet.
        let tick = klein_look::icon(icons::CHECK, 14.0).color(move || if alone { tokens().muted } else { tokens().foreground }).shrink(0.0);
        // Beside two lines it is in the middle of both.
        e.child(if hinted { tick.pin(None, None, Some(10.0), None) } else { tick });
    }
    if let Some(on) = checked {
        e.checked(on);
    }
    if let Some(n) = said.take() {
        e.label(n);
    }
    e.role(Role::MenuItem).disabled(disabled).on_click(move || {
        close();
        act();
    });
    (e, !disabled)
}

/// What opens a menu.
#[derive(Clone)]
enum Trigger {
    Dots,
    Page { title: Signal<String>, current: Signal<bool> },
    Split,
}

/// A button with a menu: three dots, unless it is the link to a page or the second half of a button.
#[must_use]
pub struct MenuButton {
    label: Signal<String>,
    entries: Rc<dyn Fn() -> Vec<Entry>>,
    trigger: Trigger,
    off: Signal<bool>,
}
impl MenuButton {
    /// `entries` is asked each time it opens.
    pub fn new<M>(label: impl Prop<String, M>, entries: impl Fn() -> Vec<Entry> + 'static) -> MenuButton {
        MenuButton { label: live(label, String::new()), entries: Rc::new(entries), trigger: Trigger::Dots, off: signal(false) }
    }
    /// As one of `page_links`.
    pub fn page<M, N>(self, title: impl Prop<String, M>, current: impl Prop<bool, N>) -> MenuButton {
        MenuButton { trigger: Trigger::Page { title: live(title, String::new()), current: live(current, false) }, ..self }
    }
    /// As the second half of a primary button: other ways to do the same.
    pub fn split(self) -> MenuButton {
        MenuButton { trigger: Trigger::Split, ..self }
    }
    pub fn disabled<M>(self, v: impl Prop<bool, M>) -> MenuButton {
        MenuButton { off: live(v, false), ..self }
    }

    pub fn el(self) -> El {
        let open = Opened::new();
        let (me, entries) = (Rc::new(Cell::new(None::<(El, Signal<bool>)>)), self.entries);
        let own = me.clone();
        let toggle = move || {
            if open.peek() {
                return open.close();
            }
            let Some((el, over)) = own.get() else { return };
            // The press on the button itself is not outside: its click closes the menu.
            open.set(Menu::new(At::El(el), entries()).keyboard(true).keeps(move || over.peek()).on_close(move || open.gone()).open());
        };
        let shown = memo(move || open.is());
        let label = self.label;
        let el = match self.trigger {
            Trigger::Dots => IconButton::new(label, icons::ELLIPSIS).expanded(shown).disabled(self.off).on_click(toggle).el(),
            Trigger::Split => Button::bare().variant(Variant::Primary).size(Size::Sm).narrow(24.0).icon(icons::CHEVRON_DOWN, 14.0).name(label).tip(label).expanded(shown).disabled(self.off).on_click(toggle).el(),
            Trigger::Page { title, current } => crate::show::page_link(title, current, Some(shown), toggle).role(Role::Button).label(label).expanded(shown),
        };
        me.set(Some((el, el.hovered())));
        el
    }
}
