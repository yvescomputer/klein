//! The box one picks from a list with.

use crate::{base::*, field::box_edge, place::*, scroll::{Bar, scroller}};
use hayai::*;
use klein_look::{Type, icons, motion::{Appear, BASE, EASE, FAST, Moves, eased}, size, surface::menu_surface, tokens, words};
use std::{cell::{Cell, RefCell}, rc::Rc, time::{Duration, Instant}};

/// `select(options, value, pick).label("Theme")`, with a width if it should have one. `options` are values with their labels.
pub fn select<T: PartialEq + Clone + 'static, M>(options: impl Prop<Vec<(T, String)>, M>, value: impl Fn() -> T + 'static, pick: impl Fn(T) + 'static) -> El {
    Select::new(options, value, pick).el()
}

/// Typed letters, which belong together while they come quickly.
#[derive(Default)]
struct Typed {
    text: String,
    at: Option<Instant>,
}
impl Typed {
    const TOGETHER: Duration = Duration::from_millis(600);
    /// What is typed with this letter. None: a space that stands alone opens and picks.
    fn add(&mut self, letter: &str, now: Instant) -> Option<String> {
        let before = self.at.filter(|t| now.duration_since(*t) < Self::TOGETHER).map_or("", |_| &self.text);
        if letter.chars().count() != 1 || (letter == " " && before.is_empty()) {
            return None;
        }
        let text = before.to_string() + &letter.to_lowercase();
        (self.text, self.at) = (text.clone(), Some(now));
        Some(text)
    }
}
/// The option typed letters go to from `from`. One letter again and again steps through those that start with it.
fn found(labels: &[String], text: &str, from: usize) -> Option<usize> {
    let first = text.chars().next()?;
    let repeat = text.chars().all(|c| c == first);
    let start = if repeat { first.to_string() } else { text.to_string() };
    (0..labels.len()).map(|i| (from + i + repeat as usize) % labels.len()).find(|i| labels[*i].to_lowercase().starts_with(&start))
}

/// A select box.
#[must_use]
pub struct Select<T: 'static> {
    options: Signal<Vec<(T, String)>>,
    value: Rc<dyn Fn() -> T>,
    pick: Rc<dyn Fn(T)>,
    confirm: bool,
    name: Option<Signal<String>>,
    off: Signal<bool>,
}
impl<T: PartialEq + Clone + 'static> Select<T> {
    pub fn new<M>(options: impl Prop<Vec<(T, String)>, M>, value: impl Fn() -> T + 'static, pick: impl Fn(T) + 'static) -> Select<T> {
        Select { options: live(options, vec![]), value: Rc::new(value), pick: Rc::new(pick), confirm: false, name: None, off: signal(false) }
    }
    /// Typing only lights a choice, and Enter takes it: for permissions.
    pub fn confirm(self) -> Select<T> {
        Select { confirm: true, ..self }
    }
    /// What a screen reader calls it. `labelled_by` on the element does as well.
    pub fn label<M>(self, v: impl Prop<String, M>) -> Select<T> {
        Select { name: Some(live(v, String::new())), ..self }
    }
    pub fn disabled<M>(self, v: impl Prop<bool, M>) -> Select<T> {
        Select { off: live(v, false), ..self }
    }

    pub fn el(self) -> El {
        let Select { options, value, pick, confirm, name, off: shut } = self;
        let chosen = memo(move || {
            let v = value();
            options.with(|o| o.iter().position(|x| x.0 == v).unwrap_or(0))
        });
        let (active, open) = (signal(0usize), Opened::new());
        let e = row().align(Align::Center).gap(8.0).h(size::CONTROL_HEIGHT).pad(11.0, 0.0).radius(size::CONTROL_RADIUS).bg(|| tokens().well);
        let off = memo(move || shut.get() || options.with(Vec::is_empty));
        let feel = Feel::of(e, off);
        let label = move || options.with(|o| o.get(chosen.get()).map_or(String::new(), |x| x.1.clone()));
        let focus = e.focused();
        // Its ring is the edge, as of any other field.
        e.border(1.0, fading(move || box_edge(false, focus.get(), feel.hover() || open.is())));
        let turn = eased(move || if open.is() { 180.0 } else { 0.0 }, BASE, EASE);
        e.children([
            words(label, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground).one_line().grow().min_w(0.0),
            // Two further right than the edge inside.
            row().w(12.0).shrink(0.0).child(klein_look::icon(icons::CHEVRON_DOWN, 14.0).color(|| tokens().muted).shrink(0.0).rotate(turn)),
        ]);
        e.opacity(move || if feel.off() { size::DISABLED_OPACITY } else { 1.0 });

        let take = Rc::new(move |i: usize| {
            let option = options.with(|o| o.get(i).cloned());
            open.close();
            if let Some((v, _)) = option.filter(|_| i != chosen.peek()) {
                pick(v);
            }
        });
        let over = e.hovered();
        let show = {
            let take = take.clone();
            Rc::new(move |at: usize| {
                if off.peek() || open.peek() {
                    return;
                }
                active.set(at);
                let take = take.clone();
                let o = Popover::new(At::El(e), Room::under_start).no_focus().keeps(move || over.peek()).on_close(move || open.gone())
                    .open(move |window| list(e, name, options, chosen, active, take, open, window));
                open.set(o);
            })
        };
        let (typed, press) = (Rc::new(RefCell::new(Typed::default())), show.clone());
        e.role(Role::ComboBox).expanded(move || open.is()).value(label).disabled(off).on_click(move || if open.peek() { open.close() } else { press(chosen.peek()) });
        if let Some(n) = name {
            e.label(n);
        }
        effect(move || if !focus.get() && open.peek() { open.close() });
        e.on_key(move |k| {
            if !k.down {
                return matches!(k.key, Key::Enter | Key::Space);
            }
            let is_open = open.peek();
            let letter = k.text.clone().or(matches!(k.key, Key::Space).then(|| " ".into()));
            if plain(k) && let Some(l) = letter.filter(|_| matches!(k.key, Key::Char(_) | Key::Space)) {
                let text = typed.borrow_mut().add(&l, now());
                if let Some(text) = text {
                    let from = if is_open { active.peek() } else { chosen.peek() };
                    if let Some(i) = options.with(|o| found(&o.iter().map(|x| x.1.clone()).collect::<Vec<_>>(), &text, from)) {
                        if is_open {
                            active.set(i);
                        } else if confirm {
                            show(i);
                        } else if i != chosen.peek() {
                            take(i);
                        }
                    }
                    return true;
                }
            }
            if !is_open {
                let opens = matches!(k.key, Key::Down | Key::Up | Key::Enter | Key::Space);
                if opens {
                    typed.borrow_mut().text.clear();
                    show(chosen.peek());
                }
                return opens;
            }
            let last = options.with(|o| o.len().saturating_sub(1));
            match k.key {
                Key::Down => active.set((active.peek() + 1).min(last)),
                Key::Up => active.set(active.peek().saturating_sub(1)),
                Key::Home => active.set(0),
                Key::End => active.set(last),
                Key::Enter | Key::Space => take(active.peek()),
                // Only the list, and not the dialog it is in.
                Key::Escape => open.close(),
                Key::Tab => {
                    open.close();
                    return false;
                }
                _ => return false,
            }
            true
        })
    }
}

/// The time by the clock of the app.
fn now() -> Instant {
    Instant::now()
}

#[allow(clippy::too_many_arguments)]
fn list<T: PartialEq + Clone + 'static>(
    trigger: El, name: Option<Signal<String>>, options: Signal<Vec<(T, String)>>, chosen: Signal<usize>, active: Signal<usize>, take: Rc<dyn Fn(usize)>, open: Opened, window: Signal<(f32, f32)>,
) -> El {
    let box_now = trigger.bounds();
    let rows = col().pad(size::MENU_PAD, size::MENU_PAD).come_into_focus(Appear::Pop, FAST);
    let last = Rc::new(Cell::new(None));
    rows.dynamic(move || {
        options.get().into_iter().enumerate().map(|(i, (_, label))| {
            let take = take.clone();
            let e = row().align(Align::Center).gap(10.0).min_h(size::ITEM_HEIGHT).pad(10.0, 6.0).radius(size::MENU_ROW_RADIUS).shrink(0.0);
            e.role(Role::ListItem).selected(move || chosen.get() == i).keep_focus().skip_tab().focus_ring(false).on_click(move || take(i));
            e.bg(move || if active.get() == i { tokens().row_highlight } else { Color::CLEAR });
            e.children([
                words(label, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground).one_line().grow().min_w(0.0),
                klein_look::icon(icons::CHECK, 14.0).color(move || if chosen.get() == i { tokens().foreground } else { Color::CLEAR }).shrink(0.0),
            ]);
            effect(move || if active.get() == i { _ = e.reveal() });
            on_real_move(e, last.clone(), move || active.set(i))
        }).collect()
    });
    let s = scroller(rows, Bar::MENU);
    s.view.contain_scroll();
    let e = menu_surface().child(s.el).appear_sharp(Appear::Pop, FAST).keep_focus();
    effect(move || {
        let (w, h) = window.get();
        if h > 0.0 {
            let tall = (h * 0.5).min(320.0);
            e.max_h(tall).max_w((w - 16.0).min(360.0).max(box_now.w)).min_w(box_now.w.min(w - 16.0).max(160.0));
            s.el.max_h(tall);
        }
    });
    // It belongs to where the box was: once that scrolls or the window changes, it goes.
    let (place, first) = (trigger.placed(), window.peek());
    effect(move || {
        let (b, w) = (place.get(), window.get());
        let moved = (b.x - box_now.x).abs() > 0.5 || (b.y - box_now.y).abs() > 0.5;
        if moved || (first.1 > 0.0 && w != first) {
            after(Duration::ZERO, move || open.close());
        }
    });
    if let Some(n) = name {
        e.label(n);
    }
    e.role(Role::List)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters_find_options() {
        let l: Vec<String> = ["Auto", "Ask first", "Full access", "Always"].map(String::from).into();
        assert_eq!(found(&l, "f", 0), Some(2));
        // The same letter again goes on to the next.
        assert_eq!((found(&l, "a", 0), found(&l, "aa", 1), found(&l, "aaa", 3)), (Some(1), Some(3), Some(0)));
        assert_eq!((found(&l, "al", 0), found(&l, "x", 0)), (Some(3), None));
        let (mut t, n) = (Typed::default(), Instant::now());
        assert_eq!(t.add(" ", n), None);
        assert_eq!(t.add("A", n).as_deref(), Some("a"));
        assert_eq!(t.add(" ", n).as_deref(), Some("a "));
        assert_eq!(t.add("f", n + Duration::from_secs(1)).as_deref(), Some("f"));
    }
}
