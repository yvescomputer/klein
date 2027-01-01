//! The composer's menus: a short list by the word it changes. One that holds more than a list has tabs at its foot, which
//! change what it lists in place. The keyboard stays in one field, so typing always finds.

use crate::{base::*, button::*, field::TextField, place::*, scroll::{Bar, scroller}, tooltip::Tip};
use hayai::*;
use klein_look::{Type, icons, motion::{Appear, FAST, Moves}, size, surface::menu_surface, tokens, words};
use std::{cell::{Cell, RefCell}, rc::Rc};

/// A colour for a hint or a tab.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Tone {
    Warning,
    Error,
}

/// Keeps a choice at the top of the list.
#[derive(Clone)]
pub struct Pinning {
    pub on: bool,
    pub toggle: Act,
    /// Among the pinned, where a mark would say nothing.
    pub unmarked: bool,
}

/// A row to choose.
#[derive(Clone)]
#[must_use]
pub struct Choice {
    key: String,
    text: String,
    quiet: Option<String>,
    content: Option<Rc<dyn Fn(Ink) -> El>>,
    lead: Option<Rc<dyn Fn(Ink) -> El>>,
    hint: Option<String>,
    tone: Option<Tone>,
    title: Option<String>,
    selected: bool,
    disabled: bool,
    apart: bool,
    stay: bool,
    pin: Option<Pinning>,
    by: Option<String>,
    run: Act,
}
impl Choice {
    /// `text` is what it says, what typing finds and what a screen reader reads.
    pub fn new(key: impl Into<String>, text: impl Into<String>, run: impl Fn() + 'static) -> Choice {
        Choice {
            key: key.into(), text: text.into(), quiet: None, content: None, lead: None, hint: None, tone: None, title: None, selected: false, disabled: false, apart: false, stay: false, pin: None,
            by: None, run: Rc::new(run),
        }
    }
    /// All it says, for finding it.
    pub fn text(&self) -> &str {
        &self.text
    }
    /// Said after the name, more quietly, such as a version. `text` still has to have all of it.
    pub fn quiet(self, name: impl Into<String>, quiet: impl Into<String>) -> Choice {
        let (name, quiet) = (name.into(), quiet.into());
        Choice { content: Some(Rc::new(move |ink| words(name.clone(), ROW).color(ink).one_line())), quiet: Some(quiet), ..self }
    }
    /// Shown in place of the text, in the ink of the row.
    pub fn content(self, f: impl Fn(Ink) -> El + 'static) -> Choice {
        Choice { content: Some(Rc::new(f)), ..self }
    }
    /// A mark of 14 before the name.
    pub fn lead(self, f: impl Fn(Ink) -> El + 'static) -> Choice {
        Choice { lead: Some(Rc::new(f)), ..self }
    }
    /// At the row's end: a word or two.
    pub fn hint(self, hint: impl Into<String>) -> Choice {
        Choice { hint: Some(hint.into()), ..self }
    }
    pub fn hint_tone(self, tone: Tone) -> Choice {
        Choice { tone: Some(tone), ..self }
    }
    pub fn title(self, title: impl Into<String>) -> Choice {
        Choice { title: Some(title.into()), ..self }
    }
    pub fn selected(self, selected: bool) -> Choice {
        Choice { selected, ..self }
    }
    pub fn disabled(self, disabled: bool) -> Choice {
        Choice { disabled, ..self }
    }
    /// Starts a new group.
    pub fn apart(self) -> Choice {
        Choice { apart: true, ..self }
    }
    /// The menu stays open after it, for one that only toggles or copies.
    pub fn stay(self) -> Choice {
        Choice { stay: true, ..self }
    }
    /// A pin at the row's end does it, and Alt+P.
    pub fn pin(self, pin: Pinning) -> Choice {
        Choice { pin: Some(pin), ..self }
    }
    /// Nothing but its tick tells that it is pinned: for a row among the pinned ones.
    pub fn unmarked(mut self) -> Choice {
        if let Some(pin) = &mut self.pin {
            pin.unmarked = true;
        }
        self
    }
    /// Something is said at its end already.
    pub fn hints(&self) -> bool {
        self.hint.is_some()
    }
    pub fn is(&self, key: &str) -> bool {
        self.key == key
    }
    /// Whose it is, where the mark before the name says so.
    pub fn by(self, by: impl Into<String>) -> Choice {
        Choice { by: Some(by.into()), ..self }
    }
}

/// What else the menu can list, as a word or a mark at its foot.
#[derive(Clone)]
pub struct ChoiceTab {
    pub key: String,
    /// What a screen reader says, and the tooltip without a `title`.
    pub text: String,
    pub content: Rc<dyn Fn(Ink) -> El>,
    pub title: Option<String>,
    pub tone: Option<Tone>,
    /// Nothing in it can be picked now.
    pub quiet: bool,
    /// Stands at the far end: about the chat, and not one more list of the same.
    pub end: bool,
    /// Not seen beside what is listed now, but the arrows still get to it.
    pub away: bool,
}
impl ChoiceTab {
    pub fn new(key: impl Into<String>, text: impl Into<String>, content: impl Fn(Ink) -> El + 'static) -> ChoiceTab {
        ChoiceTab { key: key.into(), text: text.into(), content: Rc::new(content), title: None, tone: None, quiet: false, end: false, away: false }
    }
}

const ROW: Type = Type::new(size::TEXT_META, 18.0);
/// Kept between the menu and the edge of the pane.
const MARGIN: f32 = 12.0;
/// And between it and its button.
const GAP: f32 = 6.0;

/// Where the keyboard goes when the menu closes.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Closed {
    /// Something was picked: on to the prompt.
    Picked,
    /// Back to where it was.
    Back,
}

struct Search {
    hint: Signal<String>,
    empty: Signal<String>,
    query: Signal<String>,
}
struct Tabs {
    label: String,
    all: Rc<dyn Fn() -> Vec<ChoiceTab>>,
    at: Signal<Option<String>>,
}

/// `ChoiceMenu::new(button, "Model", move || models()).open()`. `items` may read signals: the list follows them.
#[must_use]
pub struct ChoiceMenu {
    anchor: El,
    within: Option<El>,
    label: String,
    items: Rc<dyn Fn() -> Vec<Choice>>,
    end: bool,
    width: Option<f32>,
    search: Option<Search>,
    tabs: Option<Tabs>,
    note: Signal<Option<String>>,
    on_close: Rc<dyn Fn(Closed)>,
    keeps: Rc<dyn Fn() -> bool>,
}
impl ChoiceMenu {
    pub fn new(anchor: El, label: impl Into<String>, items: impl Fn() -> Vec<Choice> + 'static) -> ChoiceMenu {
        ChoiceMenu {
            anchor, within: None, label: label.into(), items: Rc::new(items), end: false, width: None, search: None, tabs: None, note: signal(None), on_close: Rc::new(|_| ()), keeps: Rc::new(|| false),
        }
    }
    /// The pane it must not leave, instead of the window.
    pub fn within(self, pane: El) -> ChoiceMenu {
        ChoiceMenu { within: Some(pane), ..self }
    }
    /// Keeps to the right edge of its button: for one at the right.
    pub fn align_end(self) -> ChoiceMenu {
        ChoiceMenu { end: true, ..self }
    }
    pub fn width(self, width: f32) -> ChoiceMenu {
        ChoiceMenu { width: Some(width), ..self }
    }
    /// Shows the field, and leaves it to `items` to find the rows for `query`. Without it, typing goes to a row.
    pub fn search<M, N>(self, hint: impl Prop<String, M>, empty: impl Prop<String, N>, query: Signal<String>) -> ChoiceMenu {
        ChoiceMenu { search: Some(Search { hint: live(hint, String::new()), empty: live(empty, String::new()), query }), ..self }
    }
    /// `at` is the one listed, and nothing for what the menu opens with.
    pub fn tabs(self, label: impl Into<String>, all: impl Fn() -> Vec<ChoiceTab> + 'static, at: Signal<Option<String>>) -> ChoiceMenu {
        ChoiceMenu { tabs: Some(Tabs { label: label.into(), all: Rc::new(all), at }), ..self }
    }
    /// A line under the rows, when something keeps them from being picked.
    pub fn note<M>(self, note: impl Prop<Option<String>, M>) -> ChoiceMenu {
        ChoiceMenu { note: live(note, None), ..self }
    }
    /// The keyboard goes back by itself. After a pick it belongs in the prompt: give it that here.
    pub fn on_close(self, f: impl Fn(Closed) + 'static) -> ChoiceMenu {
        ChoiceMenu { on_close: Rc::new(f), ..self }
    }
    /// While true, a press outside leaves it open: on the button that closes it itself.
    pub fn keeps(self, f: impl Fn() -> bool + 'static) -> ChoiceMenu {
        ChoiceMenu { keeps: Rc::new(f), ..self }
    }

    pub fn open(self) -> Overlay {
        let (how, on_close, keeps) = (Rc::new(Cell::new(Closed::Back)), self.on_close.clone(), self.keeps.clone());
        let (me, h) = (Rc::new(Cell::new(None::<Overlay>)), how.clone());
        let (anchor, within, end) = (self.anchor, self.within, self.end);
        // Made outside of the overlay, which would take them with it while it is still being placed.
        let (natural, below, most) = (signal(0.0f32), signal(false), signal((0.0f32, 0.0f32)));
        let pane = move |window: (f32, f32)| within.map_or(Rect { x: 0.0, y: 0.0, w: window.0, h: window.1 }, |e| e.bounds());
        let place = move |r: Room| {
            let (a, p, (w, h)) = (r.anchor, pane(r.window), r.size);
            let (above, under) = (a.y - p.y - MARGIN, p.y + p.h - a.y - a.h - MARGIN);
            // On its usual side when it fits there, else on whichever has more room, and never higher than that.
            let up = above >= natural.get() + GAP || above >= under;
            let (least, limit) = (p.x + MARGIN, p.x + p.w - MARGIN);
            let w = w.min((limit - least).max(0.0));
            below.set(!up);
            most.set(((limit - least).max(0.0), ((if up { above } else { under }).floor() - 8.0).max(0.0)));
            let x = least.max((if end { a.x + a.w - w } else { a.x }).min(limit - w));
            (x, if up { a.y - GAP - h } else { a.y + a.h + GAP })
        };
        let (own, h2) = (me.clone(), how.clone());
        let o = Popover::new(At::El(anchor), place).keeps(move || keeps()).on_close(move || on_close(h.get())).open(move |_| {
            let close: Rc<dyn Fn(Closed)> = Rc::new(move |to| {
                h2.set(to);
                if let Some(o) = own.get() {
                    o.close();
                }
            });
            self.panel(close, natural, below, most)
        });
        me.set(Some(o));
        o
    }

    fn panel(self, close: Rc<dyn Fn(Closed)>, natural: Signal<f32>, below: Signal<bool>, most: Signal<(f32, f32)>) -> El {
        let ChoiceMenu { label, items, width, search, tabs, note, .. } = self;
        let searches = search.is_some();
        // The list as it is now. Rows hold what cannot be compared, so a count tells of each change.
        let (all, round) = (Rc::new(RefCell::new(Vec::<Choice>::new())), signal(0u32));
        {
            let all = all.clone();
            effect(move || {
                let new = items();
                *all.borrow_mut() = new;
                round.update(|r| *r += 1);
            });
        }
        let query = search.as_ref().map_or_else(|| signal(String::new()), |s| s.query);
        let finding = memo(move || searches && !query.get().is_empty());
        // Nothing until something moves it: then it is the row in use, also once that is listed a moment later.
        let cursor = signal(None::<String>);
        let active = {
            let all = all.clone();
            memo(move || {
                round.get();
                let (all, at) = (all.borrow(), cursor.get());
                let start = || all.iter().find(|c| c.selected).or(all.iter().find(|c| !c.disabled));
                all.iter().find(|c| Some(&c.key) == at.as_ref()).or_else(|| if finding.get() { None } else { start() }).or(all.first()).map(|c| c.key.clone())
            })
        };
        let pick = {
            let close = close.clone();
            Rc::new(move |c: &Choice| {
                if c.disabled {
                    return;
                }
                if !c.stay {
                    close(Closed::Picked);
                }
                (c.run)();
            })
        };
        let held = signal(None::<f32>);

        // ---- The list ----
        let (rows, last) = (col(), Rc::new(Cell::new(None)));
        {
            let (all, pick) = (all.clone(), pick.clone());
            let empty = search.as_ref().map(|s| s.empty);
            rows.dynamic(move || {
                round.get();
                let list = all.borrow().clone();
                if list.is_empty() {
                    return empty.iter().map(|e| line(*e).role(Role::Status)).collect();
                }
                list.into_iter().map(|c| {
                    let apart = c.apart;
                    let e = choice_row(c, searches, active, cursor, pick.clone(), last.clone());
                    if apart { col().pad_each(0.0, 10.0, 0.0, 0.0).shrink(0.0).child(e) } else { e }
                }).collect()
            });
        }
        let s = scroller(rows, Bar::LIST);
        s.el.shrink(1.0).min_h(0.0).role(Role::List).label(label.clone());
        effect(move || _ = s.el.h(held.get().map_or(Len::Auto, Len::Px)));

        // ---- The field ----
        let typed = {
            let all = all.clone();
            move |next: &str| {
                if searches {
                    cursor.set(None);
                    s.view.scroll_to(None, Some(0.0), false);
                    return;
                }
                // Another letter goes on with the word, or starts a new one.
                let all = all.borrow();
                let starts = |t: &str| all.iter().find(|c| c.text.to_lowercase().starts_with(&t.to_lowercase()));
                let word = if starts(next).is_some() { next.to_string() } else { next.chars().last().map_or(String::new(), String::from) };
                if let Some(c) = starts(&word).filter(|_| !word.is_empty()) {
                    cursor.set(Some(c.key.clone()));
                }
                if word != next {
                    after(std::time::Duration::ZERO, move || query.set(word));
                }
            }
        };
        // The field stays under the eye while rows come and go.
        let was = Cell::new(!query.peek().is_empty());
        let tall = s.el.measured();
        effect(move || {
            let full = finding.get();
            if was.replace(full) != full {
                held.set(full.then(|| tall.peek().1));
            }
        });
        let hint = search.as_ref().map_or_else(|| signal(String::new()), |s| s.hint);
        let field = TextField::new(query).inline().centred().typed(ROW).label(label).hint(hint).on_change(typed).autofocus().el().role(Role::ComboBox).expanded(true);
        // The stylesheet says nothing of this hint, so it has Chromium's grey in every theme.
        effect(move || {
            tokens();
            field.hint_color(rgb(0x757575));
        });
        let turn_to = {
            let at = tabs.as_ref().map(|t| t.at);
            move |key: Option<String>| {
                query.set(String::new());
                cursor.set(None);
                if let Some(at) = at {
                    at.set(key);
                }
            }
        };
        let tabs = tabs.map(Rc::new);
        {
            let (all, tabs, turn_to) = (all.clone(), tabs.clone(), turn_to);
            field.on_key(move |k| {
                let now = || active.peek().and_then(|a| all.borrow().iter().find(|c| c.key == a).cloned());
                if k.mods.alt && k.key == Key::Char('p') {
                    let Some(pin) = now().and_then(|c| c.pin) else { return false };
                    if k.down {
                        (pin.toggle)();
                    }
                    return true;
                }
                let (finds, turns) = (finding.peek(), tabs.is_some() && query.peek().is_empty());
                let ours = match k.key {
                    Key::Up | Key::Down | Key::Enter | Key::Tab => true,
                    Key::Left | Key::Right => turns,
                    Key::Space => !finds,
                    Key::Escape => finds,
                    _ => false,
                };
                if !k.down || !ours {
                    return ours;
                }
                match k.key {
                    Key::Down | Key::Up => {
                        let all = all.borrow();
                        let (n, at) = (all.len() as i32, active.peek().and_then(|a| all.iter().position(|c| c.key == a)));
                        let by = if k.key == Key::Down { 1 } else { -1 };
                        let from = at.map_or(-1, |i| i as i32);
                        let next = (1..=n).map(|i| (from + by * i).rem_euclid(n) as usize).find(|i| !all[*i].disabled).map(|i| all[i].key.clone());
                        drop(all);
                        if next.is_some() {
                            cursor.set(next);
                        }
                    }
                    Key::Left | Key::Right => {
                        let t = tabs.as_ref().expect("it only turns with tabs");
                        let keys: Vec<Option<String>> = [None].into_iter().chain((t.all)().into_iter().map(|t| Some(t.key))).collect();
                        let at = keys.iter().position(|x| *x == t.at.peek()).unwrap_or(0);
                        let by = if k.key == Key::Right { 1 } else { keys.len() - 1 };
                        turn_to(keys[(at + by) % keys.len()].clone());
                    }
                    Key::Enter | Key::Space => if let Some(c) = now() { pick(&c) },
                    Key::Tab => close(Closed::Back),
                    Key::Escape => {
                        query.set(String::new());
                        cursor.set(None);
                    }
                    _ => {}
                }
                true
            });
        }

        // ---- All of it ----
        let inside = col().pad(size::MENU_PAD, size::MENU_PAD).shrink(1.0).min_h(0.0).come_into_focus(Appear::Pop, FAST);
        let foot = move |t: &Rc<Tabs>, top: bool| {
            let (t, turn_to) = (t.clone(), turn_to);
            col().shrink(0.0).child_if(memo(move || below.get() == top), move || tab_row(&t, finding, top, Rc::new(turn_to)))
        };
        if let Some(t) = &tabs {
            inside.child(foot(t, true));
        }
        inside.child(if searches {
            col().shrink(0.0).pad_each(0.0, 0.0, 0.0, 4.0).child(field.h(28.0).pad(8.0, 5.0))
        } else {
            // There to take what is typed, and not to be seen.
            col().pin(Some(size::MENU_PAD), Some(size::MENU_PAD), None, None).size(1.0, 1.0).clip().click_through().child(field.opacity(0.0).size(1.0, 1.0))
        });
        inside.child(s.el).child(col().shrink(0.0).child_if(memo(move || note.get().is_some()), move || line(move || note.get().unwrap_or_default())));
        if let Some(t) = &tabs {
            inside.child(foot(t, false));
        }
        let e = menu_surface().child(inside).appear_sharp(Appear::Pop, FAST).keep_focus();
        match width.or(searches.then_some(264.0)) {
            Some(w) => _ = e.w(w),
            None => _ = e.min_w(168.0),
        }
        // As high as it would be with all of its rows.
        let (size, seen, whole) = (e.measured(), s.view.measured(), s.view.content_size());
        effect(move || natural.set(size.get().1 - seen.get().1 + whole.get().1.max(seen.get().1)));
        effect(move || {
            let (w, h) = most.get();
            if w > 0.0 {
                e.max_w(w).max_h(h);
                inside.max_h(h);
            }
        });
        e
    }
}

fn line<M>(s: impl Prop<String, M>) -> El {
    col().pad(8.0, 5.0).child(words(s, ROW).color(|| tokens().muted))
}

fn capital(s: &str) -> String {
    let mut c = s.chars();
    c.next().map_or(String::new(), |f| f.to_uppercase().chain(c).collect())
}

fn choice_row(c: Choice, searches: bool, active: Signal<Option<String>>, cursor: Signal<Option<String>>, pick: Rc<impl Fn(&Choice) + 'static>, last: Rc<Cell<Option<(f32, f32)>>>) -> El {
    let key = c.key.clone();
    let on = memo(move || active.with(|a| a.as_ref() == Some(&key)));
    let e = row().align(Align::Center).gap(6.0).min_h(size::CONTROL_COMPACT).pad(8.0, 5.0).radius(size::MENU_ROW_RADIUS).shrink(0.0);
    e.bg(move || if on.get() { tokens().row_highlight } else { Color::CLEAR });
    let over = e.hovered();
    let off = c.disabled;
    let ink = memo(move || if off { tokens().muted } else { tokens().foreground });
    let side = memo(move || if on.get() { tokens().secondary } else { tokens().muted });
    if let Some(f) = &c.lead {
        let own = memo(|| tokens().secondary);
        e.child(row().pad_each(0.0, 0.0, 2.0, 0.0).shrink(0.0).opacity(if off { 0.6 } else { 1.0 }).child(f(own)));
    }
    let name = row().gap(4.0).grow().min_w(0.0).clip();
    name.child(c.content.as_ref().map_or_else(|| words(c.text.clone(), ROW).color(ink).one_line(), |f| f(ink)));
    if let Some(q) = &c.quiet {
        name.child(words(q.clone(), ROW).color(side).one_line());
    }
    e.child(name);
    if let Some(h) = &c.hint {
        let tone = c.tone;
        let ink = move || match tone {
            Some(Tone::Warning) => tokens().amber,
            Some(Tone::Error) => tokens().danger,
            None => side.get(),
        };
        e.child(row().pad_each(12.0, 0.0, 0.0, 0.0).shrink(0.0).child(words(capital(h), ROW.tabular()).color(ink).one_line()));
    }
    let tick = || klein_look::icon(icons::CHECK, 14.0).color(|| tokens().foreground).shrink(0.0);
    match &c.pin {
        None if c.selected => _ = e.child(tick()),
        // Room for the tick on every row, so that what is said at the end lines up.
        None if !searches => _ = e.child(col().size(14.0, 1.0).shrink(0.0)),
        None => {}
        Some(p) => {
            // One place for both: the tick, or that it is pinned, and under the pointer the pin to press.
            let (toggle, pinned, mark, selected) = (p.toggle.clone(), p.on, p.on && !p.unmarked, c.selected);
            let area = row().center().pin(None, Some(0.0), Some(0.0), Some(0.0)).w(30.0).cursor(Cursor::Hand).on_click(move || toggle()).skip_tab().keep_focus().focus_ring(false);
            let hot = area.hovered();
            area.semantics(|s| s.hidden = true).title(if pinned { "Unpin  Alt+P" } else { "Pin  Alt+P" });
            area.swap(over, move |over| {
                let ink = move || if hot.get() { tokens().foreground } else { tokens().muted };
                if over {
                    klein_look::icon(if pinned { icons::PIN_OFF } else { icons::PIN }, 14.0).color(ink)
                } else if selected {
                    tick()
                } else if mark {
                    klein_look::icon(icons::PIN, 12.0).color(|| tokens().muted)
                } else {
                    col()
                }
            });
            e.child(col().size(14.0, 1.0).shrink(0.0)).child(area);
        }
    }
    let more = [c.by.clone(), c.pin.as_ref().filter(|p| p.on).map(|_| "Pinned".to_string()), off.then(|| "Not available".to_string())];
    let more = more.into_iter().flatten().collect::<Vec<_>>().join(", ");
    let title = [c.by.clone(), c.title.clone()].into_iter().flatten().collect::<Vec<_>>().join("\n");
    let said = c.hint.as_ref().map_or(c.text.clone(), |h| format!("{} {}", c.text, capital(h)));
    e.role(Role::ListItem).label(said).selected(c.selected).skip_tab().keep_focus().focus_ring(false).cursor(if off { Cursor::Arrow } else { Cursor::Hand }).title(title);
    if !more.is_empty() {
        e.describe(more);
    }
    effect(move || if on.get() { _ = e.reveal() });
    let key = c.key.clone();
    on_real_move(e, last, move || if !off { cursor.set(Some(key.clone())) });
    e.on_click(move || pick(&c))
}

fn tab_row(t: &Rc<Tabs>, finding: Signal<bool>, top: bool, turn_to: Rc<dyn Fn(Option<String>)>) -> El {
    let (all, at) = (t.all.clone(), t.at);
    // One is listed: the others step back.
    let one = memo(move || at.get().is_some() && !finding.get());
    let line = row().wrap().gap(2.0).role(Role::TabList).label(t.label.clone());
    line.dynamic(move || {
        let (mut out, mut before) = (vec![], false);
        for tab in all() {
            if tab.end && !before {
                // The first at the end takes the room between.
                out.push(col().grow());
                before = true;
            }
            let (key, k) = (tab.key.clone(), tab.key.clone());
            let on = memo(move || at.with(|a| a.as_ref() == Some(&key)) && !finding.get());
            let turn_to = turn_to.clone();
            // Pressed again, it goes back to what the menu opened with.
            let e = item_button(Kind::Tile, false, move || turn_to(if on.peek() { None } else { Some(k.clone()) }), |feel| {
                let amber = tab.end && tab.tone == Some(Tone::Warning);
                let ink = memo(move || {
                    let t = tokens();
                    if amber { t.amber } else if feel.hover() || on.get() { t.foreground } else { t.muted }
                });
                let quiet = tab.quiet;
                vec![(tab.content)(ink).opacity(move || if quiet || (one.get() && !on.get() && !feel.hover()) { 0.45 } else { 1.0 })]
            });
            e.center().gap(4.0).h(28.0).min_w(30.0).pad(8.0, 0.0).radius(size::MENU_ROW_RADIUS).bg(move || if on.get() { tokens().row_highlight } else { Color::CLEAR });
            e.role(Role::Tab).label(tab.text.clone()).selected(on).skip_tab().keep_focus().title(tab.title.clone().unwrap_or(tab.text.clone()));
            if tab.end { e.max_w(128.0) } else { e.shrink(0.0) };
            if tab.away {
                e.opacity(0.0).click_through();
            }
            out.push(e);
        }
        out
    });
    if top { col().pad_each(0.0, 0.0, 0.0, 10.0) } else { col().pad_each(0.0, 10.0, 0.0, 0.0) }.child(line)
}
