//! Dialogs: the window goes out of focus behind them, the keyboard stays in them and goes back to where it was.

use crate::{base::*, button::*, field::TextField, scroll::{Bar, scrollbar, scroller}, select::Select};
use hayai::*;
use klein_look::{Type, icons::{self, Icon}, motion::{Appear, BASE, EASE, Moves, SLOW, eased}, size, surface::{DEFOCUS, DIALOG, Frost, PAGE, dialog_surface}, tokens, words};
use std::{cell::Cell, rc::Rc};

/// What kind of window in the window it is.
#[derive(Clone, Copy, PartialEq, Eq, Debug, Default)]
pub enum Sheet {
    #[default]
    Dialog,
    /// Pages with a list of them at the left: settings.
    Workspace,
    /// Search and commands, near the top.
    Palette,
}

/// Closes the dialog it was given for. What `closable` says does not matter to it.
#[derive(Clone)]
pub struct Close(Rc<Cell<Option<Overlay>>>);
impl Close {
    pub fn now(&self) {
        if let Some(o) = self.0.get() {
            o.close();
        }
    }
    /// For `on_click`.
    pub fn act(&self) -> impl Fn() + Clone + 'static {
        let me = self.clone();
        move || me.now()
    }
}

/// `--dialog-inset`: around what is in a dialog.
pub const INSET: f32 = 20.0;

/// `Dialog::new("Rename chat").open(|close| col().children(…))`
#[must_use]
pub struct Dialog {
    sheet: Sheet,
    label: Signal<String>,
    described: Option<String>,
    compact: bool,
    width: Option<f32>,
    /// Takes the whole window but for the margin.
    expanded: Signal<bool>,
    height: Option<f32>,
    bare: bool,
    alert: bool,
    closable: Signal<bool>,
    on_escape: Option<Rc<dyn Fn() -> bool>>,
    on_dismiss: Option<Rc<dyn Fn() -> bool>>,
    on_close: Act,
}
impl Dialog {
    /// `label` is its name for a screen reader, usually its title.
    pub fn new<M>(label: impl Prop<String, M>) -> Dialog {
        Dialog {
            sheet: Sheet::Dialog, label: live(label, String::new()), described: None, compact: false, width: None, expanded: signal(false), height: None, bare: false, alert: false, closable: signal(true), on_escape: None, on_dismiss: None, on_close: Rc::new(|| ()),
        }
    }
    pub fn sheet(self, sheet: Sheet) -> Dialog {
        Dialog { sheet, ..self }
    }
    /// 380 wide, for a question.
    pub fn compact(self) -> Dialog {
        Dialog { compact: true, ..self }
    }
    /// At most this wide, rather than 480.
    pub fn width(self, width: f32) -> Dialog {
        Dialog { width: Some(width), ..self }
    }
    /// This high where there is room, whatever is in it.
    pub fn height(self, height: f32) -> Dialog {
        Dialog { height: Some(height), ..self }
    }
    /// Without room around what is in it, for a dialog with parts that reach its edges. They keep `INSET` themselves.
    pub fn bare(self) -> Dialog {
        Dialog { bare: true, ..self }
    }
    /// `alertdialog`: it interrupts. `body` is read out with its name.
    pub fn alert(self, body: impl Into<String>) -> Dialog {
        Dialog { alert: true, described: Some(body.into()), ..self }
    }
    /// While false, neither Escape nor a press beside it closes it: something in it must not be interrupted.
    pub fn closable<M>(self, v: impl Prop<bool, M>) -> Dialog {
        Dialog { closable: live(v, true), ..self }
    }
    /// Asked first when Escape is pressed. True: that was dealt with, and the dialog stays.
    pub fn on_escape(self, f: impl Fn() -> bool + 'static) -> Dialog {
        Dialog { on_escape: Some(Rc::new(f)), ..self }
    }
    /// Asked before Escape or a press beside it closes it. True: it stays, and perhaps asks whether to lose what was typed.
    pub fn on_dismiss(self, f: impl Fn() -> bool + 'static) -> Dialog {
        Dialog { on_dismiss: Some(Rc::new(f)), ..self }
    }
    /// Runs once it is closed, however that came.
    pub fn on_close(self, f: impl Fn() + 'static) -> Dialog {
        Dialog { on_close: Rc::new(f), ..self }
    }

    /// Opens it with what `build` makes in it.
    pub fn open(self, build: impl FnOnce(Close) -> El) -> Overlay {
        let (closable, on_escape, on_dismiss, on_close) = (self.closable, self.on_escape.clone(), self.on_dismiss.clone(), self.on_close.clone());
        let close = Close(Rc::default());
        let c = close.clone();
        let o = overlay(Anchor::Window).within(Align::Stretch, Align::Stretch).margin(0.0).modal(Color::CLEAR).motion(None)
            .may_close(move || !on_escape.as_ref().is_some_and(|f| f()) && closable.peek() && !on_dismiss.as_ref().is_some_and(|f| f()))
            .on_close(move || on_close())
            .open(move || if self.sheet == Sheet::Workspace { self.window(c, build) } else { klein_look::on_glass(|| self.window(c, build)) });
        close.0.set(Some(o));
        o
    }

    fn window(self, close: Close, build: impl FnOnce(Close) -> El) -> El {
        let root = col().fill();
        let all = root.measured();
        let (sheet, closable, on_dismiss, expanded) = (self.sheet, self.closable, self.on_dismiss, self.expanded);
        // Only once it was there without the blur can it go out of focus.
        let (pressed, c) = (Cell::new(false), close.clone());
        let back = defocused().keep_focus().on_event(move |e| match e {
            Event::Down(_) => {
                pressed.set(true);
                true
            }
            Event::Up(_) => {
                if pressed.replace(false) && closable.peek() && !on_dismiss.as_ref().is_some_and(|f| f()) {
                    c.now();
                }
                true
            }
            _ => false,
        });
        let (part, pad) = if sheet == Sheet::Workspace { (PAGE, 0.0) } else if sheet == Sheet::Palette { (DIALOG, 0.0) } else { (DIALOG, if self.bare { 0.0 } else { INSET }) };
        let e = dialog_surface(size::RADIUS_XL, part).appear_sharp(Appear::Pop, BASE);
        // With no field to start in, the dialog holds the keyboard itself, without a ring. Whatever in it asks for it does so
        // later, and the last one gets it.
        e.focusable().skip_tab().focus_ring(false).autofocus();
        let inside = if self.compact {
            let list = col().pad(pad, pad).gap(12.0).child(build(close));
            let s = scroller(list, Bar::PAGE);
            // Once it scrolls, the bar has a strip of its own.
            let (high, whole) = (s.view.measured(), s.view.content_size());
            let strip = memo(move || if whole.get().1 > high.get().1 + 0.5 { Bar::PAGE.strip } else { 0.0 });
            effect(move || _ = list.pad_each(pad, pad, pad + strip.get(), pad));
            e.child(s.el.radius(size::RADIUS_XL).clip());
            s.el
        } else {
            // Rounded as well, so that what fills it to its corners stays in them.
            let list = col().pad(pad, pad).gap(12.0).radius(size::RADIUS_XL).clip().shrink(1.0).min_h(0.0).child(build(close).shrink(1.0).min_h(0.0));
            e.child(list);
            list
        };
        inside.come_into_focus(Appear::Pop, BASE);
        let most = self.width.unwrap_or(match sheet {
            Sheet::Dialog if self.compact => 380.0,
            Sheet::Dialog => 480.0,
            Sheet::Workspace => 940.0,
            Sheet::Palette => 600.0,
        });
        let want = self.height.or((sheet == Sheet::Workspace).then_some(708.0));
        let tall = e.measured();
        effect(move || {
            let (w, h) = all.get();
            if h <= 0.0 {
                return;
            }
            let (x, top, low) = match sheet {
                Sheet::Workspace if w <= 620.0 => (0.0, 0.0, 0.0),
                Sheet::Workspace => ((w * 0.03).clamp(16.0, 48.0), (h * 0.04).clamp(14.0, 40.0), (h * 0.04).clamp(14.0, 40.0)),
                _ => {
                    let p = (h * 0.04).clamp(12.0, 24.0);
                    (p, if sheet == Sheet::Palette { (h * 0.12).min(112.0) } else { p }, p)
                }
            };
            let most = if expanded.get() { f32::INFINITY } else { most };
            let (wide, room) = ((w - 2.0 * x).min(most).max(0.0), (h - top - low).max(0.0));
            e.w(wide).max_h(room);
            inside.max_h(room);
            if let Some(want) = want {
                let high = if expanded.get() || sheet == Sheet::Workspace && w <= 620.0 { room } else { want.min(room) };
                e.h(high);
                inside.h(high);
            }
            let y = if sheet == Sheet::Palette { top } else { top + (room - tall.get().1) / 2.0 };
            e.pin(Some((w - wide) / 2.0), Some(y), None, None);
        });
        e.role(Role::Dialog).label(self.label);
        e.semantics(|s| s.modal = true);
        if let Some(d) = self.described {
            e.describe(d);
        }
        if self.alert {
            e.live(Say::Now);
        }
        root.children([back, e])
    }
}

/// The window behind a dialog, going out of focus.
fn defocused() -> El {
    let there = signal(false);
    let k = eased(move || if there.get() { 1.0 } else { 0.0 }, SLOW, EASE);
    there.set(true);
    let e = col().fill();
    effect(move || {
        let (t, k) = (tokens(), k.get());
        let all = t.exact.background;
        if t.solid {
            e.bg(t.popover);
            return;
        }
        e.material(Frost { blur: DEFOCUS.blur * k, saturation: 1.0 + (DEFOCUS.saturation - 1.0) * k }.material(all.fade(0.30 * k as f64).into()));
    });
    e
}

// ---- What dialogs are made of ----

/// The title of a dialog.
pub fn dialog_title<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::new(size::TEXT_TITLE, 24.0).weight(size::MEDIUM)).color(|| tokens().foreground).role(Role::Heading)
}
/// What it is about. It scrolls when it is very long.
pub fn dialog_body<M>(s: impl Prop<String, M>) -> El {
    let s = scroller(words(s, Type::UI).color(|| tokens().secondary), Bar::PAGE);
    let all = window_size(this_window());
    effect(move || _ = s.el.max_h((all.get().1 * 0.4).max(40.0)));
    s.el
}
/// The title beside a cross that closes it. `icon` is 16; `actions` stand before the cross.
pub fn dialog_head<M>(title: impl Prop<String, M>, icon: Option<Icon>, actions: impl IntoIterator<Item = El>, closable: Signal<bool>, close: impl Fn() + 'static) -> El {
    let e = row().align(Align::Center).gap(8.0).h(24.0).shrink(0.0);
    if let Some(i) = icon {
        e.child(klein_look::icon(i, 16.0).color(|| tokens().secondary).shrink(0.0));
    }
    // The cross itself, and not the room around it, is at the edge of the dialog.
    let cross = row().w(22.0).h(28.0).shrink(0.0).child(close_button("Close", closable, close).shrink(0.0));
    e.child(dialog_title(title).grow().min_w(0.0)).children(actions).child(cross)
}
fn close_button<M>(name: impl Prop<String, M>, closable: Signal<bool>, close: impl Fn() + 'static) -> El {
    IconButton::new(name, icons::X).tip("Close  Esc").disabled(move || !closable.get()).on_click(close).el()
}
/// The buttons at its foot, 8 further down than the gap of the dialog.
pub fn dialog_actions(buttons: impl IntoIterator<Item = El>) -> El {
    col().pad_each(0.0, 8.0, 0.0, 0.0).shrink(0.0).child(row().wrap().align(Align::Center).justify(Justify::End).gap(8.0).children(buttons))
}
/// Files and the like that an action touches: the first eight of them, and how many more.
pub fn dialog_list(all: &[String]) -> El {
    const MOST: usize = 8;
    let set = Type::new(size::TEXT_META, 20.0);
    let set = Type { tracking: Type::UI.tracking * Type::UI.size / set.size, ..set };
    let list = col().pad(12.0, 8.0).role(Role::List);
    for s in all.iter().take(MOST) {
        use crate::tooltip::Tip;
        list.child(words(s.clone(), set).color(|| tokens().foreground).one_line().role(Role::ListItem).title(s.clone()));
    }
    if all.len() > MOST {
        list.child(words(format!("and {} more", all.len() - MOST), set).color(|| tokens().muted).role(Role::ListItem));
    }
    let s = scroller(list, Bar::PAGE);
    s.el.radius(size::RADIUS_MD).bg(|| tokens().well).max_h(168.0)
}
/// A quiet line.
pub fn dialog_hint<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::META).color(|| tokens().secondary)
}
/// What went wrong.
pub fn dialog_error<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::META).color(|| tokens().rose).role(Role::Alert)
}

/// Asks for one line of text.
#[must_use]
pub struct InputDialog {
    title: String,
    initial: String,
    confirm: String,
    unchanged: bool,
    submit: Rc<dyn Fn(String)>,
    on_close: Act,
}
impl InputDialog {
    /// `submit` gets what was typed, without the spaces around it, once the dialog is closed.
    pub fn new(title: impl Into<String>, initial: impl Into<String>, confirm: impl Into<String>, submit: impl Fn(String) + 'static) -> InputDialog {
        InputDialog { title: title.into(), initial: initial.into(), confirm: confirm.into(), unchanged: false, submit: Rc::new(submit), on_close: Rc::new(|| ()) }
    }
    /// What is suggested can be taken as it is. A new name still has to be another.
    pub fn allow_unchanged(self) -> InputDialog {
        InputDialog { unchanged: true, ..self }
    }
    pub fn on_close(self, f: impl Fn() + 'static) -> InputDialog {
        InputDialog { on_close: Rc::new(f), ..self }
    }
    pub fn open(self) -> Overlay {
        let InputDialog { title, initial, confirm, unchanged, submit, on_close } = self;
        Dialog::new(title.clone()).compact().on_close(move || on_close()).open(move |close| {
            let text = signal(initial.clone());
            let old = initial.trim().to_string();
            let good = memo(move || text.with(|t| !t.trim().is_empty() && (unchanged || t.trim() != old)));
            let (c, s) = (close.clone(), submit);
            let send = Rc::new(move || {
                if good.peek() {
                    let t = text.peek().trim().to_string();
                    c.now();
                    s(t);
                }
            });
            let enter = send.clone();
            col().gap(12.0).children([
                dialog_title(title.clone()),
                TextField::new(text).label(title).autofocus().selected().on_submit(move |_| enter()).el(),
                dialog_actions([
                    Button::new("Cancel").on_click(close.act()).el(),
                    Button::new(confirm).variant(Variant::Primary).disabled(move || !good.get()).on_click(move || send()).el(),
                ]),
            ])
        })
    }
}

/// Asks before something that cannot be undone, or only says something.
#[must_use]
pub struct ConfirmDialog {
    title: String,
    body: String,
    list: Vec<String>,
    confirm: String,
    danger: bool,
    cancel_first: Option<bool>,
    acknowledge: bool,
    act: Act,
    on_close: Act,
}
impl ConfirmDialog {
    /// `act` runs once it is closed.
    pub fn new(title: impl Into<String>, body: impl Into<String>, confirm: impl Into<String>, act: impl Fn() + 'static) -> ConfirmDialog {
        ConfirmDialog {
            title: title.into(), body: body.into(), list: vec![], confirm: confirm.into(), danger: false, cancel_first: None, acknowledge: false, act: Rc::new(act), on_close: Rc::new(|| ()),
        }
    }
    /// What it touches, under the body.
    pub fn list(self, list: impl IntoIterator<Item = String>) -> ConfirmDialog {
        ConfirmDialog { list: list.into_iter().collect(), ..self }
    }
    /// It destroys something: Enter cancels.
    pub fn danger(self) -> ConfirmDialog {
        ConfirmDialog { danger: true, ..self }
    }
    /// Whether the keyboard is on Cancel, so that Enter backs out of a question one may not have meant to raise.
    pub fn cancel_first(self, on: bool) -> ConfirmDialog {
        ConfirmDialog { cancel_first: Some(on), ..self }
    }
    /// Only says something, with one button.
    pub fn acknowledge(self) -> ConfirmDialog {
        ConfirmDialog { acknowledge: true, ..self }
    }
    pub fn on_close(self, f: impl Fn() + 'static) -> ConfirmDialog {
        ConfirmDialog { on_close: Rc::new(f), ..self }
    }
    pub fn open(self) -> Overlay {
        let first = self.cancel_first.unwrap_or(self.danger);
        let on_close = self.on_close.clone();
        Dialog::new(self.title.clone()).compact().alert(self.body.clone()).on_close(move || on_close()).open(move |close| {
            let e = col().gap(12.0).children([dialog_title(self.title), dialog_body(self.body)]);
            if !self.list.is_empty() {
                e.child(dialog_list(&self.list));
            }
            let (c, act) = (close.clone(), self.act);
            let mut buttons = vec![];
            if !self.acknowledge {
                buttons.push(Button::new("Cancel").autofocus(first).on_click(close.act()).el());
            }
            buttons.push(Button::new(self.confirm).variant(if self.danger { Variant::Danger } else { Variant::Primary }).autofocus(!first || self.acknowledge).on_click(move || {
                c.now();
                act();
            }).el());
            e.child(dialog_actions(buttons))
        })
    }
}

// ---- Pages ----

/// A page of a workspace dialog. The first of a `group` has its name over it.
#[derive(Clone, PartialEq)]
pub struct Section {
    pub id: String,
    pub label: String,
    pub group: Option<String>,
    pub icon: Icon,
}

/// A dialog with pages, such as settings.
#[must_use]
pub struct WorkspaceDialog {
    label: String,
    close_label: String,
    sections: Signal<Vec<Section>>,
    filtered: Signal<bool>,
    current: Signal<String>,
    select: Rc<dyn Fn(String)>,
    sidebar: Option<Build>,
    filled: Signal<bool>,
    dialog: Dialog,
}
/// What a workspace dialog gives to those who built it.
#[derive(Clone, Copy)]
pub struct Page {
    /// What scrolls. New for each page.
    pub view: El,
}
impl WorkspaceDialog {
    /// `select` is asked for a page, and sets `current` to show it.
    pub fn new<M>(label: impl Into<String>, sections: impl Prop<Vec<Section>, M>, current: Signal<String>, select: impl Fn(String) + 'static) -> WorkspaceDialog {
        let label = label.into();
        WorkspaceDialog {
            dialog: Dialog::new(label.clone()).sheet(Sheet::Workspace), label, close_label: "Close".into(), sections: live(sections, vec![]), filtered: signal(false), current, select: Rc::new(select), sidebar: None, filled: signal(false),
        }
    }
    /// Over the list of pages: a search field.
    pub fn sidebar(self, f: impl Fn() -> El + 'static) -> WorkspaceDialog {
        WorkspaceDialog { sidebar: Some(Rc::new(f)), ..self }
    }
    /// The pages listed are those a search found.
    pub fn filtered<M>(self, v: impl Prop<bool, M>) -> WorkspaceDialog {
        WorkspaceDialog { filtered: live(v, false), ..self }
    }
    /// While the page is as high as the dialog, at least, and what grows in it does.
    pub fn filled(self, v: Signal<bool>) -> WorkspaceDialog {
        WorkspaceDialog { filled: v, ..self }
    }
    /// While the page takes the place of its title and the list of pages too, in a dialog as large as the window lets it be.
    pub fn expanded(self, v: Signal<bool>) -> WorkspaceDialog {
        WorkspaceDialog { dialog: Dialog { expanded: v, ..self.dialog }, ..self }
    }
    pub fn close_label(self, s: impl Into<String>) -> WorkspaceDialog {
        WorkspaceDialog { close_label: s.into(), ..self }
    }
    /// Asked first when Escape is pressed, as of `Dialog`.
    pub fn on_escape(self, f: impl Fn() -> bool + 'static) -> WorkspaceDialog {
        WorkspaceDialog { dialog: self.dialog.on_escape(f), ..self }
    }
    pub fn on_close(self, f: impl Fn() + 'static) -> WorkspaceDialog {
        WorkspaceDialog { dialog: self.dialog.on_close(f), ..self }
    }

    /// `page` builds what is on the page with this id, each time another is shown.
    pub fn open(self, page: impl Fn(String, Page) -> El + 'static) -> Overlay {
        let WorkspaceDialog { label, close_label, sections, filtered, current, select, sidebar, filled, dialog } = self;
        let expanded = dialog.expanded;
        let all = window_size(this_window());
        dialog.open(move |close| {
            let narrow = memo(move || all.get().0 <= 620.0);
            let less = memo(move || all.get().0 <= 850.0);
            let title = move || sections.with(|s| s.iter().find(|s| s.id == current.get()).map_or(String::new(), |s| s.label.clone()));
            let region = signal(None::<El>);
            let page = Rc::new(page);

            let nav_all = (label.clone(), select.clone(), sidebar);
            let nav = move |narrow: bool| {
                let (label, select, sidebar) = nav_all.clone();
                let name = format!("{label} navigation");
                let e = col().gap(12.0);
                e.children(sidebar.map(|f| f()));
                let shown = memo(move || !expanded.get());
                if narrow {
                    return col().visible(shown).bg(|| tokens().well).children([e.pad(8.0, 8.0), col().h(1.0).bg(|| tokens().hairline)]).role(Role::Group).label(name);
                }
                e.pad_each(10.0, 14.0, 10.0, 0.0).grow().min_w(0.0).child(section_nav(sections, filtered, current, select, region));
                let whole = row().visible(shown).shrink(0.0).bg(|| tokens().well).children([e, col().w(1.0).bg(|| tokens().hairline)]);
                whole.w(move || if less.get() { 178.0 } else { 208.0 }).role(Role::Group).label(name)
            };

            let main = col().grow().min_w(0.0).min_h(0.0);
            let head = row().visible(move || !expanded.get()).align(Align::Center).gap(8.0).shrink(0.0).z(1);
            effect(move || {
                let inset = if narrow.get() { 16.0 } else if less.get() { 22.0 } else { 32.0 };
                if narrow.get() { head.min_h(48.0).pad_each(inset, 8.0, 10.0, 8.0) } else { head.min_h(60.0).pad_each(inset, 14.0, 14.0, 6.0) };
            });
            let (pick, name) = (select, format!("{label} section"));
            head.child(row().grow().min_w(0.0).swap(narrow, move |narrow| {
                let pick = pick.clone();
                if narrow {
                    return Select::new(move || sections.with(|s| s.iter().map(|s| (s.id.clone(), s.label.clone())).collect::<Vec<_>>()), move || current.get(), move |id| pick(id)).label(name.clone()).el().grow();
                }
                words(title, Type::new(size::TEXT_TITLE, 20.0).weight(size::MEDIUM).tracking(-0.005)).color(|| tokens().foreground).role(Role::Heading)
            }));
            head.child(close_button(close_label, signal(true), close.act()));
            let body = col().grow().min_h(0.0);
            body.swap(current, move |id| {
                let view = col().scroll().scrollbars(Bars::Never).contain_scroll().grow().min_h(0.0).focusable().focus_ring(false).role(Role::Group).label(title);
                region.set(Some(view));
                let content = col().pad_each(0.0, 0.0, Bar::PAGE.strip, 0.0).child(page(id, Page { view })).appear(Appear::In, BASE);
                let high = view.measured();
                effect(move || _ = content.min_h(if filled.get() { high.get().1 } else { 0.0 }));
                view.child(content);
                col().grow().min_h(0.0).children([view, strip(view), scrollbar(view, Bar::PAGE)])
            });
            main.children([head, body]);
            let whole = col().grow().min_h(0.0);
            whole.swap(narrow, {
                let parts = Rc::new((nav, main));
                move |narrow| {
                    let (nav, main) = (&parts.0, parts.1);
                    if narrow { col().grow().children([nav(true), main]) } else { row().grow().children([nav(false), main]) }
                }
            });
            whole
        })
    }
}

/// What goes under the title goes out of focus there.
fn strip(view: El) -> El {
    let at = view.scrolled();
    // A filter under a mask: blurred less the further down, in a few steps, as Hayai masks no glass.
    let e = col().pin(Some(0.0), Some(0.0), Some(Bar::PAGE.strip), None).h(32.0).click_through().opacity(move || (at.get().1 / 24.0).clamp(0.0, 1.0));
    const STEPS: u32 = 4;
    for i in 0..STEPS {
        let blur = 6.0 * (STEPS - i) as f32 / STEPS as f32;
        e.child(col().h(32.0 / STEPS as f32).material(Frost::blur(blur).material(Color::CLEAR)));
    }
    e.child(col().fill().bg(|| Fill::vertical(tokens().popover, klein_look::fade(tokens().popover, 0.0))))
}

fn section_nav(sections: Signal<Vec<Section>>, filtered: Signal<bool>, current: Signal<String>, select: Rc<dyn Fn(String)>, region: Signal<Option<El>>) -> El {
    let list = col().gap(1.0).pad_each(0.0, 0.0, 0.0, 16.0);
    list.dynamic(move || {
        let found = filtered.get();
        let mut out = vec![];
        if found {
            out.push(section_label("Matching sections".into()));
        }
        let all = sections.get();
        for (i, s) in all.iter().enumerate() {
            let new = s.group.clone().filter(|g| !found && (i == 0 || all[i - 1].group.as_ref() != Some(g)));
            let link = section_link(s.clone(), current, select.clone(), region);
            out.push(match new {
                Some(g) => col().pad_each(0.0, if i == 0 { 0.0 } else { 16.0 }, 0.0, 0.0).children([section_label(g), link]),
                None => link,
            });
        }
        out
    });
    let s = scroller(list, Bar::MENU);
    s.view.contain_scroll();
    // Moving the keyboard never opens a page. Enter and Space do.
    s.el.grow().min_h(0.0).arrow_keys(Arrows::Any).on_key(|k| plain(k) && matches!(k.key, Key::Char(_)))
}
fn section_label(s: String) -> El {
    col().pad(12.0, 5.0).child(words(s, Type::new(size::TEXT_META, 20.0)).color(|| tokens().muted))
}
fn section_link(s: Section, current: Signal<String>, select: Rc<dyn Fn(String)>, region: Signal<Option<El>>) -> El {
    let id = s.id.clone();
    let on = memo(move || current.with(|c| *c == id));
    let (pointer, id) = (Rc::new(Cell::new(false)), s.id.clone());
    let (pressed, by_key) = (pointer.clone(), pointer.clone());
    let e = item_button(Kind::Row, false, move || {
        select(id.clone());
        if !pointer.take() {
            // Chosen with the keyboard or by assistive technology, which then goes on in the page.
            after(std::time::Duration::ZERO, move || if let Some(r) = region.peek() { _ = r.focus() });
        }
    }, |feel| {
        let ink = move || if on.get() || feel.hover() { tokens().foreground } else { tokens().muted };
        let text = fading(move || if on.get() || feel.hover() { tokens().foreground } else { tokens().secondary });
        vec![klein_look::icon(s.icon, 16.0).color(ink).shrink(0.0), words(s.label, Type::new(size::TEXT_UI, 20.0)).color(text).one_line()]
    });
    let over = e.hovered();
    e.on_event(move |e| {
        if let Event::Down(_) = e {
            pressed.set(true);
        }
        false
    });
    e.on_key(move |_| {
        by_key.set(false);
        false
    });
    effect(move || if on.get() { _ = e.reveal() });
    e.min_h(30.0).pad(12.0, 5.0).gap(10.0).radius(size::RADIUS_MD).selected(on).bg(fading(move || if on.get() { tokens().selected } else if over.get() { tokens().hover } else { Color::CLEAR }))
}
