//! The button that copies something, and says whether it worked.

use crate::{base::*, button::*};
use hayai::*;
use klein_look::icons::{self, Icon};
use std::{rc::Rc, time::Duration};

#[derive(Clone, Copy, PartialEq, Debug, Default)]
pub enum Appearance {
    #[default]
    Icon,
    Text,
    Both,
}

/// What it copies arrives here. `None`: there was nothing to have.
pub type Copied = Box<dyn FnOnce(Option<String>)>;

/// `CopyButton::new("Copy", || Some(text)).el()`
#[must_use]
pub struct CopyButton {
    label: String,
    name: Option<String>,
    icon: Icon,
    look: Appearance,
    variant: Variant,
    size: Size,
    off: Signal<bool>,
    source: Rc<dyn Fn(Copied)>,
    result: Option<Rc<dyn Fn(bool)>>,
    write: Rc<dyn Fn(String) -> bool>,
}
impl CopyButton {
    /// `text` is only asked for when it is pressed.
    pub fn new(label: impl Into<String>, text: impl Fn() -> Option<String> + 'static) -> CopyButton {
        CopyButton::later(label, move |done| done(text()))
    }
    /// The same for a text that takes time: `ask` calls what it is given once it has it.
    pub fn later(label: impl Into<String>, ask: impl Fn(Copied) + 'static) -> CopyButton {
        CopyButton {
            label: label.into(), name: None, icon: icons::COPY, look: Appearance::Icon, variant: Variant::Secondary, size: Size::Md, off: signal(false), source: Rc::new(ask), result: None,
            write: Rc::new(|s| {
                request(Request::CopyText(s));
                true
            }),
        }
    }
    pub fn name(self, name: impl Into<String>) -> CopyButton {
        CopyButton { name: Some(name.into()), ..self }
    }
    pub fn icon(self, icon: Icon) -> CopyButton {
        CopyButton { icon, ..self }
    }
    pub fn appearance(self, look: Appearance) -> CopyButton {
        CopyButton { look, ..self }
    }
    pub fn variant(self, variant: Variant) -> CopyButton {
        CopyButton { variant, ..self }
    }
    pub fn size(self, size: Size) -> CopyButton {
        CopyButton { size, ..self }
    }
    pub fn disabled<M>(self, v: impl Prop<bool, M>) -> CopyButton {
        CopyButton { off: live(v, false), ..self }
    }
    /// Told how it went. The button then leaves saying it aloud to whoever asked.
    pub fn on_result(self, f: impl Fn(bool) + 'static) -> CopyButton {
        CopyButton { result: Some(Rc::new(f)), ..self }
    }
    /// Copies in another way, and says whether that worked.
    pub fn write(self, f: impl Fn(String) -> bool + 'static) -> CopyButton {
        CopyButton { write: Rc::new(f), ..self }
    }

    pub fn el(self) -> El {
        let said_it = signal(None::<bool>);
        // Copied again meanwhile, it does not start over, as the words did not change.
        let clear = Rc::new(std::cell::Cell::new(None::<Timer>));
        effect(move || {
            if let Some(t) = clear.take() {
                t.stop();
            }
            if let Some(ok) = said_it.get() {
                clear.set(Some(after(Duration::from_millis(if ok { 1600 } else { 4000 }), move || said_it.set(None))));
            }
        });
        let (source, write, result) = (self.source, self.write, self.result);
        let speaks = result.is_none();
        let copy = move || {
            let (write, result) = (write.clone(), result.clone());
            source(Box::new(move |text| {
                let ok = text.is_some_and(|t| write(t));
                said_it.set(Some(ok));
                if let Some(f) = result {
                    f(ok);
                }
            }));
        };
        let words = move |s: Option<bool>| s.map(|ok| if ok { "Copied" } else { "Copy failed" });
        let name = self.name.unwrap_or_else(|| self.label.clone());
        let (n, icon) = (name.clone(), self.icon);
        let tip = move || words(said_it.get()).map_or(n.clone(), String::from);
        let glyph = move |ink: Ink| col().size(14.0, 14.0).swap(said_it, move |s| {
            let i = match s {
                None => icon,
                Some(true) => icons::CHECK,
                Some(false) => icons::TRIANGLE_ALERT,
            };
            klein_look::icon(i, 14.0).color(ink)
        });
        let copied = move || said_it.get() == Some(true);
        let e = if self.look == Appearance::Icon {
            IconButton::painted(name, glyph).size(self.size).tip(tip).copied(copied).disabled(self.off).on_click(copy).el()
        } else {
            let label = self.label;
            let b = Button::new(move || words(said_it.get()).map_or(label.clone(), String::from)).name(name).variant(self.variant).size(self.size).tip(tip).copied(copied).disabled(self.off).on_click(copy);
            if self.look == Appearance::Both { b.lead(glyph) } else { b }.el()
        };
        if speaks { e.child(said(move || words(said_it.get()).unwrap_or_default())) } else { e }
    }
}
