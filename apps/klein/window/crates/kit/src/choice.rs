//! What is set rather than done: toggles, checkboxes, radios, segmented controls, sliders, colours.

use crate::base::*;
use hayai::*;
use klein_look::{Type, fade, icons::Icon, motion::{self, BASE, EASE, FAST}, size, tokens, words};
use std::{cell::Cell, rc::Rc};

// ---- Toggle ----

/// The track of a toggle without the switch around it, for what is a button itself.
pub fn toggle_track<M>(checked: impl Prop<bool, M>, over: impl Fn() -> bool + 'static) -> El {
    let on = live(checked, false);
    let track = fading(move || {
        let t = tokens();
        let x = &t.exact;
        if on.get() { t.foreground } else { x.foreground.mix(if over() { 0.28 } else { 0.20 }, x.shade).into() }
    });
    let knob = col().pin(Some(2.0), Some(2.0), None, None).size(14.0, 14.0).radius(7.0).click_through()
        .bg(move || if on.get() { tokens().background } else { rgb(0xFFFFFF) })
        .shadows(move || if on.get() { vec![] } else { vec![Shadow { color: rgb(0).a(0.22), x: 0.0, y: 1.0, blur: 2.0, spread: 0.0 }] })
        .offset(motion::eased(move || if on.get() { 12.0 } else { 0.0 }, BASE, EASE).map_to(|x| (x, 0.0)));
    col().size(30.0, 18.0).shrink(0.0).radius(9.0).bg(track).child(knob)
}

trait MapTo<T> {
    fn map_to<U: 'static>(self, f: impl Fn(T) -> U + 'static) -> impl Fn() -> U + 'static;
}
impl<T: Clone + 'static> MapTo<T> for Signal<T> {
    fn map_to<U: 'static>(self, f: impl Fn(T) -> U + 'static) -> impl Fn() -> U + 'static {
        move || f(self.get())
    }
}

/// A switch. It shows what `checked` says, and asks for the other with `change`. Name it with `label` or `labelled_by`.
pub fn toggle<M, N>(checked: impl Prop<bool, M>, off: impl Prop<bool, N>, change: impl Fn(bool) + 'static) -> El {
    let (on, off) = (live(checked, false), live(off, false));
    let e = col().pad(0.0, 2.0).shrink(0.0).radius(11.0);
    let feel = Feel::of(e, off);
    e.role(Role::Switch).checked(on).disabled(off).on_click(move || change(!on.peek()));
    e.opacity(move || if feel.off() { size::DISABLED_OPACITY } else { 1.0 });
    ring(e.child(toggle_track(on, move || feel.hover())), 11.0, 1.0, move || feel.key())
}

// ---- Checkbox and radio ----

/// Whether a checkbox is ticked, or stands for several of which only some are.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Tick {
    #[default]
    Off,
    On,
    Some,
}
impl From<bool> for Tick {
    fn from(on: bool) -> Tick {
        if on { Tick::On } else { Tick::Off }
    }
}
impl IntoProp<Tick> for bool {
    fn into_prop(self) -> Tick {
        self.into()
    }
}

pub fn checkbox<M, N>(checked: impl Prop<Tick, M>, off: impl Prop<bool, N>, change: impl Fn(bool) + 'static) -> El {
    let (on, off) = (live(checked, Tick::Off), live(off, false));
    let e = row().center().size(16.0, 16.0).shrink(0.0).radius(size::RADIUS_XS);
    let feel = Feel::of(e, off);
    let set = move || on.get() != Tick::Off;
    e.role(Role::Checkbox).checked(move || on.get() == Tick::On).disabled(off).on_click(move || change(on.peek() != Tick::On));
    effect(move || {
        let some = on.get() == Tick::Some;
        e.semantics(|s| s.mixed = some);
    });
    e.bg(fading(move || if set() { tokens().foreground } else { Color::CLEAR }));
    e.border(1.5, fading(move || {
        let t = tokens();
        let x = &t.exact;
        if set() { t.foreground } else if feel.hover() { x.foreground.fade(0.50).into() } else { x.foreground.mix(0.36, x.shade).into() }
    }));
    e.opacity(move || if feel.off() { size::DISABLED_OPACITY } else { 1.0 });
    let grown = motion::eased(move || if set() { 1.0 } else { 0.0 }, FAST, EASE);
    let some = memo(move || on.get() == Tick::Some);
    e.child(row().center().size(10.0, 10.0).click_through().scale(grown).swap(some, |some| {
        if some {
            return col().size(8.0, 2.0).radius(1.0).bg(|| tokens().background);
        }
        let tick = Path::svg("M20 6 9 17l-5-5").expect("a path that is always the same").scaled(10.0 / 24.0);
        path(tick).size(10.0, 10.0).stroked(Stroke::new(3.5 * 10.0 / 24.0).cap(Cap::Round).join(Join::Round), || Fill::from(tokens().background))
    }));
    ring(e, size::RADIUS_XS, 2.0, move || feel.key())
}

/// One of a set; the set is a `radio_group`. Drawn as Chromium draws its own, in the colour of the text.
pub fn radio<M, N>(checked: impl Prop<bool, M>, off: impl Prop<bool, N>, choose: impl Fn() + 'static) -> El {
    let (on, off) = (live(checked, false), live(off, false));
    let e = row().center().size(13.0, 13.0).shrink(0.0).radius(6.5);
    let feel = Feel::of(e, off);
    e.role(Role::Radio).checked(on).disabled(off).on_click(move || if !on.peek() { choose() });
    e.bg(|| if tokens().dark { rgb(0x3B3B3B) } else { rgb(0xFFFFFF) });
    e.border(1.0, move || {
        let t = tokens();
        match (on.get(), t.dark, feel.hover()) {
            (true, ..) => t.foreground,
            (_, true, false) => rgb(0x858585),
            (_, true, true) => rgb(0xACACAC),
            (_, false, false) => rgb(0x767676),
            (_, false, true) => rgb(0x4F4F4F),
        }
    });
    e.opacity(move || if feel.off() { size::DISABLED_OPACITY } else { 1.0 });
    e.child(col().size(7.0, 7.0).radius(3.5).click_through().bg(move || if on.get() { tokens().foreground } else { Color::CLEAR }));
    ring(e, 6.5, 1.0, move || feel.key())
}

/// Radio buttons among which the arrows, Home and End choose, round and round. Tab stops at the one chosen.
pub fn radio_group(children: impl IntoIterator<Item = El>) -> El {
    radio_keys(col().children(children))
}
/// `radio-keys.ts`: makes `el` a group of choices. Those in it are elements with the role `Radio`.
pub fn radio_keys(el: El) -> El {
    // Letters do not jump from one to the next here, as they would in a group of Hayai's.
    el.role(Role::RadioGroup).arrow_keys(Arrows::Any).on_key(|k| plain(k) && matches!(k.key, Key::Char(_)))
}

// ---- Segmented ----

/// One of a few, side by side.
#[derive(Clone, PartialEq, Debug)]
pub struct Segment<T> {
    pub value: T,
    pub label: String,
    /// Drawn 14 wide before the label.
    pub icon: Option<Icon>,
    pub disabled: bool,
}
impl<T> Segment<T> {
    pub fn new(value: T, label: impl Into<String>) -> Segment<T> {
        Segment { value, label: label.into(), icon: None, disabled: false }
    }
    pub fn icon(self, icon: Icon) -> Segment<T> {
        Segment { icon: Some(icon), ..self }
    }
}

/// `segmented([("off", "Off"), ("on", "On")].map(|(v, l)| Segment::new(v, l)), mode, |v| mode.set(v))`
pub fn segmented<T: PartialEq + Clone + 'static, M>(options: impl IntoIterator<Item = Segment<T>>, value: impl Fn() -> T + 'static, off: impl Prop<bool, M>, change: impl Fn(T) + 'static) -> El {
    segments(options, value, off, change, 28.0, (10.0, 4.0))
}

/// The same for the head of a tab: 28 high in all.
pub fn segmented_tight<T: PartialEq + Clone + 'static, M>(options: impl IntoIterator<Item = Segment<T>>, value: impl Fn() -> T + 'static, off: impl Prop<bool, M>, change: impl Fn(T) + 'static) -> El {
    segments(options, value, off, change, 24.0, (8.0, 2.0))
}

fn segments<T: PartialEq + Clone + 'static, M>(options: impl IntoIterator<Item = Segment<T>>, value: impl Fn() -> T + 'static, off: impl Prop<bool, M>, change: impl Fn(T) + 'static, high: f32, pad: (f32, f32)) -> El {
    let all: Vec<Segment<T>> = options.into_iter().collect();
    let (now, off, change) = (signal(None::<usize>), live(off, false), Rc::new(change));
    let values: Vec<T> = all.iter().map(|s| s.value.clone()).collect();
    effect(move || {
        let v = value();
        now.set(values.iter().position(|x| *x == v));
    });
    let e = row().radius(size::RADIUS_MD).pad(2.0, 2.0).shrink(0.0).bg(|| tokens().well);
    for (i, s) in all.into_iter().enumerate() {
        let (shut, change, v) = (s.disabled, change.clone(), s.value);
        let o = row().center().min_h(high).pad(pad.0, pad.1).radius(size::RADIUS_SM);
        let gone = memo(move || shut || off.get());
        let feel = Feel::of(o, gone);
        let on = move || now.get() == Some(i);
        o.role(Role::Radio).checked(on).disabled(gone).on_click(move || change(v.clone()));
        o.bg(fading(move || if on() { tokens().pressed } else { Color::CLEAR }));
        o.opacity(move || if feel.off() { size::DISABLED_OPACITY } else { 1.0 });
        let ink = fading(move || if on() || feel.hover() { tokens().foreground } else { tokens().muted });
        if let Some(i) = s.icon {
            o.gap(5.0).child(klein_look::icon(i, 14.0).color(ink).shrink(0.0));
        }
        o.child(words(s.label, Type::new(size::TEXT_META, 16.0).weight(450.0)).color(ink).one_line());
        e.child(ring(o, size::RADIUS_SM, 1.0, move || feel.key()));
    }
    radio_keys(e)
}

// ---- Slider ----

/// A number between two others, in steps. Give it a width, and a name with `label`.
pub fn slider<M, N>(value: impl Prop<f32, M>, limits: std::ops::RangeInclusive<f32>, step: f32, off: impl Prop<bool, N>, change: impl Fn(f32) + 'static) -> El {
    const THUMB: f32 = 13.0;
    let (min, max) = (*limits.start(), *limits.end());
    let (value, off) = (live(value, min), live(off, false));
    let e = row().align(Align::Center).h(18.0).w(129.0).shrink(1.0);
    let feel = Feel::of(e, off);
    let room = e.measured();
    let part = move |v: f32| if max > min { ((v - min) / (max - min)).clamp(0.0, 1.0) } else { 0.0 };
    let near = move |v: f32| {
        let v = if step > 0.0 { min + ((v - min) / step).round() * step } else { v };
        // Steps of a tenth would otherwise end in 0.30000001.
        ((v * 1e4).round() / 1e4).clamp(min, max)
    };
    let change = Rc::new(change);
    let set = {
        let change = change.clone();
        move |v: f32| {
            let v = near(v);
            if v != value.peek() {
                change(v);
            }
        }
    };
    let held = Rc::new(Cell::new(None::<f32>));
    let drag = signal(false);
    e.role(Role::Slider).focusable().disabled(off).number(move || (value.get() as f64, min as f64, max as f64)).semantics(|s| s.step = Some(if step > 0.0 { step } else { (max - min) / 100.0 } as f64));
    e.on_event(move |ev| {
        if off.peek() {
            return false;
        }
        let w = (room.peek().0 - THUMB).max(1.0);
        match ev {
            Event::Down(p) if p.button == PointerButton::Left => {
                let middle = part(value.peek()) * w + THUMB / 2.0;
                // Taken by the thumb it keeps its distance to the pointer, elsewhere it comes to it.
                let apart = if (p.x - middle).abs() <= THUMB / 2.0 { p.x - middle } else { 0.0 };
                held.set(Some(apart));
                drag.set(true);
                e.focus();
                set(min + (p.x - apart - THUMB / 2.0) / w * (max - min));
                true
            }
            Event::Move(p) => match held.get() {
                Some(apart) => {
                    set(min + (p.x - apart - THUMB / 2.0) / w * (max - min));
                    true
                }
                None => false,
            },
            Event::Up(_) | Event::Cancel => {
                drag.set(false);
                held.take().is_some()
            }
            Event::Key(k) if plain(k) => {
                // As in Chromium: a page is a tenth of the whole, and at least a step.
                let one = if step > 0.0 { step } else { (max - min) / 100.0 };
                let page = ((max - min) / 10.0).max(one);
                let v = value.peek();
                let to = match k.key {
                    Key::Right | Key::Up => v + one,
                    Key::Left | Key::Down => v - one,
                    Key::PageUp => v + page,
                    Key::PageDown => v - page,
                    Key::Home => min,
                    Key::End => max,
                    _ => return false,
                };
                if k.down {
                    set(to);
                }
                true
            }
            Event::Assist(a) => {
                let one = if step > 0.0 { step } else { (max - min) / 100.0 };
                match a {
                    Assist::SetNumber(v) => set(*v as f32),
                    Assist::Increment => set(value.peek() + one),
                    Assist::Decrement => set(value.peek() - one),
                    _ => return false,
                }
                true
            }
            _ => false,
        }
    });
    let at = memo(move || part(value.get()));
    // The track is filled up to the same part of its whole length, which is not quite where the thumb is.
    let filled = col().pin(Some(0.0), Some(0.0), None, Some(0.0)).bg(|| tokens().foreground).w(move || Len::Part(at.get()));
    let track = col().h(3.0).grow().radius(1.5).clip().bg(|| fade(tokens().foreground, 0.14)).child(filled);
    let big = motion::eased(move || if feel.hover() || drag.get() { 1.2 } else { 1.0 }, FAST, EASE);
    let thumb = col().size(THUMB, THUMB).radius(THUMB / 2.0).bg(|| tokens().foreground).scale(big);
    edge(thumb, THUMB / 2.0, 0.0, 4.0, move || if feel.key() { fade(tokens().foreground, 0.16) } else { Color::CLEAR });
    effect(move || {
        let w = (room.get().0 - THUMB).max(0.0);
        thumb.pin(Some(at.get() * w), Some(2.5), None, None);
    });
    e.opacity(move || if feel.off() { size::DISABLED_OPACITY } else { 1.0 });
    ring(e.children([track, thumb]), 0.0, 1.0, move || feel.key())
}

// ---- Colour ----

/// A swatch with its colour in words. `choose` opens whatever one picks a colour with.
pub fn color_field<M>(value: impl Prop<String, M>, choose: impl Fn() + 'static) -> El {
    let hex = live(value, String::new());
    let e = row().align(Align::Center).gap(8.0);
    let feel = Feel::of(e, signal(false));
    let swatch = col().size(24.0, 24.0).radius(size::RADIUS_SM).shrink(0.0).bg(move || klein_look::themes::normalize_hex(&hex.get()).map_or(Color::CLEAR, |h| rgb(u32::from_str_radix(&h[1..], 16).unwrap_or(0))))
        .border(1.0, || fade(tokens().foreground, 0.16));
    edge(swatch, size::RADIUS_SM, 2.0, 2.0, move || if feel.key() { fade(tokens().foreground, 0.32) } else { Color::CLEAR });
    let code = Type::new(size::TEXT_META, 20.0).body().mono();
    e.role(Role::Button).value(hex).on_click(choose).children([swatch, words(hex, code).color(|| tokens().muted).min_w(52.5)])
}
