//! Buttons, icon buttons, rows and tiles that are buttons, and Send.

use crate::{base::*, tooltip::Tip};
use hayai::*;
use klein_look::{Type, icons::{self, Icon}, size, tokens, words};
use std::rc::Rc;

/// What a button looks like.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Variant {
    #[default]
    Secondary,
    /// The one thing to do here.
    Primary,
    Ghost,
    Link,
    Danger,
    DangerGhost,
    /// What is primary elsewhere, on a page of settings: a page has no one thing to do.
    Page,
    /// On a row of a dialog's list, which lights up itself under the pointer.
    Row,
}

/// 24, 28, 32 and 40 high.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Size {
    Xs,
    Sm,
    #[default]
    Md,
    Lg,
}
impl Size {
    /// How its words are set.
    pub fn words(self) -> Type {
        match self {
            Size::Xs => Type::new(size::TEXT_MICRO, 16.0),
            Size::Sm => Type::new(size::TEXT_META, 16.0),
            Size::Md => Type::new(size::TEXT_UI, 20.0),
            Size::Lg => Type::new(size::TEXT_BODY, 20.0),
        }
    }
    /// Radius, room at the sides and above, height, gap.
    fn room(self) -> (f32, f32, f32, f32, f32) {
        match self {
            Size::Xs => (size::RADIUS_SM, 6.0, 4.0, 24.0, 4.0),
            Size::Sm => (size::RADIUS_SM, 10.0, 6.0, size::CONTROL_COMPACT, 6.0),
            Size::Md => (size::CONTROL_RADIUS, 12.0, 6.0, size::CONTROL_HEIGHT, 6.0),
            Size::Lg => (size::CONTROL_RADIUS, 16.0, 10.0, size::CONTROL_LARGE, 8.0),
        }
    }
}

type Paint = Rc<dyn Fn(Ink) -> El>;

/// What buttons have in common.
struct Parts {
    name: Option<Signal<String>>,
    tip: Option<Signal<String>>,
    off: Signal<bool>,
    still: Signal<bool>,
    pressed: Option<Signal<bool>>,
    expanded: Option<Signal<bool>>,
    copied: Signal<bool>,
    act: Act,
    autofocus: bool,
    url: Option<String>,
}
impl Parts {
    fn new() -> Parts {
        Parts { name: None, tip: None, off: signal(false), still: signal(false), pressed: None, expanded: None, copied: signal(false), act: Rc::new(|| ()), autofocus: false, url: None }
    }
    fn held(&self) -> impl Fn() -> bool + Copy + 'static {
        let (a, b) = (self.pressed, self.expanded);
        move || a.is_some_and(|s| s.get()) || b.is_some_and(|s| s.get())
    }
    /// Off in either way.
    fn shut(&self) -> impl Fn() -> bool + Copy + 'static {
        let (a, b) = (self.off, self.still);
        move || a.get() || b.get()
    }
    /// Gives `e` its meaning, and its click.
    fn wire(self, e: El) -> El {
        let (still, act, url) = (self.still, self.act, self.url);
        e.role(if url.is_some() { Role::Link } else if self.pressed.is_some() { Role::Toggle } else { Role::Button }).disabled(self.off);
        e.on_click(move || {
            if still.peek() {
                return;
            }
            if let Some(u) = &url {
                request(Request::OpenUrl(u.clone()));
            }
            act();
        });
        if let Some(n) = self.name {
            e.label(n);
        }
        if let Some(p) = self.pressed {
            e.checked(p);
        }
        if let Some(x) = self.expanded {
            e.expanded(x);
        }
        if let Some(t) = self.tip {
            e.title(t);
        }
        if self.autofocus {
            e.autofocus();
        }
        e
    }
}

macro_rules! shared {
    () => {
        /// What it does.
        pub fn on_click(mut self, f: impl Fn() + 'static) -> Self {
            self.parts.act = Rc::new(f);
            self
        }
        pub fn disabled<M>(mut self, v: impl Prop<bool, M>) -> Self {
            self.parts.off = live(v, false);
            self
        }
        /// `aria-disabled`: looks disabled and does nothing, but can have the keyboard, so that what explains it is found.
        pub fn unavailable<M>(mut self, v: impl Prop<bool, M>) -> Self {
            self.parts.still = live(v, false);
            self
        }
        /// A toggle: held down while on.
        pub fn pressed<M>(mut self, v: impl Prop<bool, M>) -> Self {
            self.parts.pressed = Some(live(v, false));
            self
        }
        /// What it opens is open.
        pub fn expanded<M>(mut self, v: impl Prop<bool, M>) -> Self {
            self.parts.expanded = Some(live(v, false));
            self
        }
        /// Green: it has just been copied.
        pub fn copied<M>(mut self, v: impl Prop<bool, M>) -> Self {
            self.parts.copied = live(v, false);
            self
        }
        /// What a screen reader says, when the words on it are not enough.
        pub fn name<M>(mut self, v: impl Prop<String, M>) -> Self {
            self.parts.name = Some(live(v, String::new()));
            self
        }
        /// Shown after a while under the pointer.
        pub fn tip<M>(mut self, v: impl Prop<String, M>) -> Self {
            self.parts.tip = Some(live(v, String::new()));
            self
        }
        /// Has the keyboard as soon as it is there.
        pub fn autofocus(mut self, on: bool) -> Self {
            self.parts.autofocus = on;
            self
        }
        /// A link: opens this address.
        pub fn link_to(mut self, url: impl Into<String>) -> Self {
            self.parts.url = Some(url.into());
            self
        }
    };
}

/// A text action. `Button::new("Save").variant(Variant::Primary).on_click(save).el()`
#[must_use]
pub struct Button {
    label: Option<Signal<String>>,
    variant: Variant,
    size: Size,
    lead: Option<Paint>,
    trail: Option<Paint>,
    width: Option<f32>,
    parts: Parts,
}
impl Button {
    pub fn new<M>(label: impl Prop<String, M>) -> Button {
        Button { label: Some(live(label, String::new())), ..Button::bare() }
    }
    /// Without words: it needs a `name`, and something with `lead`.
    pub fn bare() -> Button {
        Button { label: None, variant: Variant::default(), size: Size::default(), lead: None, trail: None, width: None, parts: Parts::new() }
    }
    pub fn variant(self, variant: Variant) -> Button {
        Button { variant, ..self }
    }
    pub fn size(self, size: Size) -> Button {
        Button { size, ..self }
    }
    /// An icon before the words.
    pub fn icon(self, i: Icon, size: f32) -> Button {
        self.lead(move |ink| klein_look::icon(i, size).color(ink))
    }
    /// Anything before the words, in the ink of the button.
    pub fn lead(self, f: impl Fn(Ink) -> El + 'static) -> Button {
        Button { lead: Some(Rc::new(f)), ..self }
    }
    /// Anything after the words.
    pub fn trail(self, f: impl Fn(Ink) -> El + 'static) -> Button {
        Button { trail: Some(Rc::new(f)), ..self }
    }
    /// No room at the sides, and this wide: the half of a split button.
    pub(crate) fn narrow(self, width: f32) -> Button {
        Button { width: Some(width), ..self }
    }
    shared!();

    pub fn el(self) -> El {
        let (radius, x, y, high, gap) = if self.variant == Variant::Link {
            (size::RADIUS_XS, 0.0, 0.0, 20.0, self.size.room().4)
        } else {
            self.size.room()
        };
        let e = row().center().gap(gap).pad(x, y).min_h(high).radius(radius).shrink(0.0);
        if let Some(w) = self.width {
            e.pad(0.0, y).w(w);
        }
        let (v, held, shut) = (self.variant, self.parts.held(), self.parts.shut());
        let feel = Feel::of(e, memo(shut));
        let copied = self.parts.copied;
        e.bg(fading(move || {
            let t = tokens();
            let x = &t.exact;
            let (over, down, off, on) = (feel.hover(), feel.press(), shut(), held());
            match v {
                Variant::Page if off => t.selected,
                Variant::Page if over => t.pressed,
                Variant::Page => t.selected,
                Variant::Primary | Variant::Danger if off => t.selected,
                Variant::Primary if down => x.action.mix(0.80, x.foreground).into(),
                Variant::Primary if over => x.action.mix(0.90, x.foreground).into(),
                Variant::Primary => t.action,
                Variant::Danger if over => x.danger.mix(0.88, x.foreground).into(),
                Variant::Danger => t.danger,
                Variant::Link if down && !over => x.foreground.fade(0.16).into(),
                Variant::Link => Color::CLEAR,
                Variant::DangerGhost if over => x.danger.fade(0.09).into(),
                Variant::Ghost if on => t.selected,
                Variant::Ghost if over => t.hover,
                Variant::Ghost | Variant::DangerGhost => Color::CLEAR,
                Variant::Row if over => t.selected,
                Variant::Row => Color::CLEAR,
                Variant::Secondary if down => x.foreground.fade(0.16).into(),
                Variant::Secondary if over || on => t.pressed,
                Variant::Secondary => t.selected,
            }
        }));
        let ink = fading(move || {
            let t = tokens();
            match v {
                Variant::Primary | Variant::Danger | Variant::Page if shut() => t.muted,
                Variant::Page => t.foreground,
                Variant::Primary => t.on_action,
                Variant::Danger => t.on_danger,
                Variant::Link => t.computer_accent_text,
                Variant::DangerGhost => t.danger,
                Variant::Ghost if copied.get() => t.green,
                Variant::Ghost if feel.hover() || held() => t.foreground,
                Variant::Ghost => t.muted,
                Variant::Row if !feel.hover() => t.secondary,
                Variant::Secondary | Variant::Row => t.foreground,
            }
        });
        let solid = matches!(v, Variant::Primary | Variant::Danger);
        let fades = !solid && v != Variant::Page;
        e.opacity(klein_look::motion::eased(move || if shut() && fades { size::DISABLED_OPACITY } else { 1.0 }, klein_look::motion::FAST, klein_look::motion::EASE));
        let ty = self.size.words().weight(if solid { size::MEDIUM } else { 450.0 });
        if let Some(f) = self.lead {
            e.child(f(ink).shrink(0.0));
        }
        if let Some(l) = self.label {
            e.child(if v == Variant::Link { underlined(l, ty, ink, 3.0, move || feel.hover()) } else { words(l, ty).color(ink) });
        }
        if let Some(f) = self.trail {
            e.child(f(ink).shrink(0.0));
        }
        ring(self.parts.wire(e), radius, 1.0, move || feel.key())
    }
}

/// An icon that is a button. Its name is also its tooltip, unless there is another.
#[must_use]
pub struct IconButton {
    size: Size,
    paint: Paint,
    danger: bool,
    over_image: bool,
    on: Signal<bool>,
    parts: Parts,
}
impl IconButton {
    /// `icon` is drawn 16 wide. `paint` takes another.
    pub fn new<M>(name: impl Prop<String, M>, icon: Icon) -> IconButton {
        IconButton::painted(name, move |ink| klein_look::icon(icon, 16.0).color(ink))
    }
    pub fn painted<M>(name: impl Prop<String, M>, paint: impl Fn(Ink) -> El + 'static) -> IconButton {
        let mut parts = Parts::new();
        parts.name = Some(live(name, String::new()));
        IconButton { size: Size::default(), paint: Rc::new(paint), danger: false, over_image: false, on: signal(false), parts }
    }
    pub fn size(self, size: Size) -> IconButton {
        IconButton { size, ..self }
    }
    pub fn danger(self) -> IconButton {
        IconButton { danger: true, ..self }
    }
    /// Lies on a picture.
    pub fn over_image(self) -> IconButton {
        IconButton { over_image: true, ..self }
    }
    /// `data-on`: lit, without saying so.
    pub fn on<M>(self, v: impl Prop<bool, M>) -> IconButton {
        IconButton { on: live(v, false), ..self }
    }
    shared!();

    pub fn el(mut self) -> El {
        let wide = match self.size {
            Size::Xs | Size::Sm => 24.0,
            Size::Md => 28.0,
            Size::Lg => size::CONTROL_HEIGHT,
        };
        let radius = if self.over_image { wide / 2.0 } else if matches!(self.size, Size::Xs | Size::Sm) { size::RADIUS_SM } else { size::RADIUS_MD };
        let e = row().center().size(wide, wide).radius(radius).shrink(0.0);
        let (held, shut, lit) = (self.parts.held(), self.parts.shut(), self.on);
        let feel = Feel::of(e, memo(shut));
        let (danger, over_image, copied) = (self.danger, self.over_image, self.parts.copied);
        let held = move || held() || lit.get();
        e.bg(fading(move || {
            let t = tokens();
            let (over, down, on) = (feel.hover(), feel.press(), held());
            if over_image {
                // What is on a picture looks the same in every theme.
                return match (danger && feel.key(), over) {
                    (true, false) => t.danger,
                    (_, true) => rgb(0).a(0.82),
                    _ => rgb(0).a(0.62),
                };
            }
            if danger && over {
                t.exact.danger.fade(0.10).into()
            } else if down {
                t.pressed
            } else if on {
                t.selected
            } else if danger && feel.key() {
                t.exact.danger.fade(0.10).into()
            } else if over {
                t.hover
            } else if feel.key() {
                t.faint
            } else {
                Color::CLEAR
            }
        }));
        let ink = fading(move || {
            let t = tokens();
            if copied.get() {
                t.green
            } else if over_image {
                rgb(0xFFFFFF)
            } else if danger && (feel.hover() || feel.key()) {
                t.danger
            } else if feel.hover() || held() || feel.key() {
                t.foreground
            } else {
                t.muted
            }
        });
        e.opacity(klein_look::motion::eased(move || if shut() { size::DISABLED_OPACITY } else { 1.0 }, klein_look::motion::FAST, klein_look::motion::EASE));
        e.child((self.paint)(ink));
        self.parts.tip = self.parts.tip.or(self.parts.name);
        ring(self.parts.wire(e), radius, 1.0, move || feel.key())
    }
}

/// Composed content that is a button: what is in it is up to who uses it.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Kind {
    Row,
    Tile,
    Trigger,
    Disclosure,
    Inline,
}

/// A button around `content`, which is built with how the button feels. It has the layout, the wash under the pointer and the
/// ring of its kind; change the rest on the element.
pub fn item_button<M>(kind: Kind, off: impl Prop<bool, M>, act: impl Fn() + 'static, content: impl FnOnce(Feel) -> Vec<El>) -> El {
    let off = live(off, false);
    let e = row();
    let feel = Feel::of(e, off);
    let whole = !matches!(kind, Kind::Tile | Kind::Inline);
    let radius = if kind == Kind::Inline { 0.0 } else { size::ITEM_RADIUS };
    e.radius(radius).on_click(act).disabled(off).role(Role::Button);
    if whole {
        e.align(Align::Center).gap(8.0).bg(move || if feel.hover() { tokens().hover } else { Color::CLEAR });
    }
    if kind == Kind::Row {
        e.min_h(size::ITEM_HEIGHT).pad(8.0, 5.0);
    }
    e.opacity(move || if feel.off() { size::DISABLED_OPACITY } else { 1.0 });
    e.children(content(feel));
    ring(e, radius, if whole { -size::FOCUS_RING } else { 1.0 }, move || feel.key())
}

/// Sends what is in the composer, or stops the agent.
#[must_use]
pub struct SendButton {
    stop: Signal<bool>,
    wide: f32,
    paint: Option<Paint>,
    parts: Parts,
}
impl SendButton {
    pub fn new() -> SendButton {
        SendButton { stop: signal(false), wide: size::CONTROL_HEIGHT, paint: None, parts: Parts::new() }
    }
    /// Shows Stop instead.
    pub fn stop<M>(self, v: impl Prop<bool, M>) -> SendButton {
        SendButton { stop: live(v, false), ..self }
    }
    pub fn compact(self) -> SendButton {
        SendButton { wide: size::CONTROL_COMPACT, ..self }
    }
    /// How wide it is; the composer has one of 30.
    pub fn wide(self, wide: f32) -> SendButton {
        SendButton { wide, ..self }
    }
    /// Something else than the arrow.
    pub fn paint(self, f: impl Fn(Ink) -> El + 'static) -> SendButton {
        SendButton { paint: Some(Rc::new(f)), ..self }
    }
    shared!();

    pub fn el(mut self) -> El {
        let e = row().center().size(self.wide, self.wide).radius(self.wide / 2.0).shrink(0.0);
        let shut = self.parts.shut();
        let feel = Feel::of(e, memo(shut));
        let stop = self.stop;
        e.bg(fading(move || {
            let (t, over, down) = (tokens(), feel.hover(), feel.press());
            let x = &t.exact;
            match (shut(), down, over) {
                (true, ..) => t.selected,
                (_, true, _) => x.foreground.mix(0.74, x.shade).into(),
                (_, _, true) => x.foreground.mix(0.86, x.shade).into(),
                _ => t.foreground,
            }
        }));
        let ink = fading(move || if shut() { tokens().muted } else { tokens().background });
        let paint = self.paint.unwrap_or_else(|| Rc::new(|ink| klein_look::icon(icons::ARROW_UP, 16.0).color(ink)));
        e.swap(move || stop.get(), move |stop| if stop { col().size(9.0, 9.0).radius(2.0).bg(ink) } else { paint(ink) });
        let name = self.parts.name.unwrap_or_else(|| memo(move || if stop.get() { "Stop" } else { "Send" }.to_string()));
        self.parts.name = Some(name);
        self.parts.tip = self.parts.tip.or(Some(name));
        ring(self.parts.wire(e), self.wide / 2.0, 1.0, move || feel.key())
    }
}
impl Default for SendButton {
    fn default() -> Self {
        SendButton::new()
    }
}
