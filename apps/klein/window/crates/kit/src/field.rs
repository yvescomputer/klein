//! Fields for text, and the labels over them.

use crate::{base::*, button::{IconButton, Size}, menu::{Entry, Menu, MenuItem}, place::At};
use hayai::*;
use klein_look::{Type, Typed, icons, motion, size, tokens, words};
use std::{cell::Cell, rc::Rc};

/// What a field looks like around its text.
#[derive(Clone, Copy, PartialEq, Debug, Default)]
enum Dress {
    /// A box with an edge.
    #[default]
    Box,
    /// Only the text: what it is in has the box.
    Inline,
}

/// A field. `TextField::new(name).label("Project name").el()`
#[must_use]
pub struct TextField {
    text: Signal<String>,
    lines: Option<u32>,
    ty: Type,
    centred: bool,
    plain_hint: bool,
    dress: Dress,
    name: Option<Signal<String>>,
    hint: Option<Signal<String>>,
    off: Signal<bool>,
    invalid: Signal<bool>,
    password: bool,
    autofocus: bool,
    selected: bool,
    submit: Option<Rc<dyn Fn(&str)>>,
    change: Option<Rc<dyn Fn(&str)>>,
}
impl TextField {
    /// One line.
    pub fn new(text: Signal<String>) -> TextField {
        TextField {
            text, lines: None, ty: Type::new(size::TEXT_UI, 20.0), centred: false, plain_hint: false, dress: Dress::Box, name: None, hint: None, off: signal(false), invalid: signal(false), password: false, autofocus: false,
            selected: false, submit: None, change: None,
        }
    }
    /// Several lines, at least so many. It grows with its text up to half of the window.
    pub fn area(text: Signal<String>, lines: u32) -> TextField {
        TextField { lines: Some(lines), ..TextField::new(text) }
    }
    /// For code.
    pub fn mono(self) -> TextField {
        TextField { ty: Type::new(size::TEXT_CODE, 20.0).mono(), ..self }
    }
    /// Without the box.
    pub fn inline(self) -> TextField {
        TextField { dress: Dress::Inline, ..self }
    }
    /// Set otherwise than other fields.
    pub fn typed(self, ty: Type) -> TextField {
        TextField { ty, ..self }
    }
    /// Chromium centres the letters themselves in a field that is higher than its line, and not the line.
    pub fn centred(self) -> TextField {
        TextField { centred: true, ..self }
    }
    /// The stylesheet says nothing of its hint, so that has the one grey Chromium gives it in every theme.
    pub fn plain_hint(self) -> TextField {
        TextField { plain_hint: true, ..self }
    }
    /// What a screen reader calls it.
    pub fn label<M>(self, v: impl Prop<String, M>) -> TextField {
        TextField { name: Some(live(v, String::new())), ..self }
    }
    /// Shown while it is empty.
    pub fn hint<M>(self, v: impl Prop<String, M>) -> TextField {
        TextField { hint: Some(live(v, String::new())), ..self }
    }
    pub fn disabled<M>(self, v: impl Prop<bool, M>) -> TextField {
        TextField { off: live(v, false), ..self }
    }
    /// `aria-invalid`.
    pub fn invalid<M>(self, v: impl Prop<bool, M>) -> TextField {
        TextField { invalid: live(v, false), ..self }
    }
    pub fn password(self) -> TextField {
        TextField { password: true, ..self }
    }
    pub fn autofocus(self) -> TextField {
        TextField { autofocus: true, ..self }
    }
    /// Starts with all of its text selected, so that typing replaces it.
    pub fn selected(self) -> TextField {
        TextField { selected: true, ..self }
    }
    /// Enter was pressed.
    pub fn on_submit(self, f: impl Fn(&str) + 'static) -> TextField {
        TextField { submit: Some(Rc::new(f)), ..self }
    }
    /// It was typed in.
    pub fn on_change(self, f: impl Fn(&str) + 'static) -> TextField {
        TextField { change: Some(Rc::new(f)), ..self }
    }

    pub fn el(self) -> El {
        let e = if self.lines.is_some() { editor(self.text) } else { input(self.text) };
        let ty = self.ty;
        if self.lines.is_none() && (self.centred || self.dress == Dress::Box) {
            e.typed(move || {
                let scale = klein_look::scale().get();
                let (above, below) = klein_look::extent(ty.size * scale, scale);
                ty.line((above + below) / scale)
            });
        } else {
            e.typed(ty);
        }
        e.color(|| tokens().foreground).caret_jumps().focus_ring(false).disabled(self.off);
        let plain = self.plain_hint;
        effect(move || {
            let t = tokens();
            _ = e.caret(t.foreground, 1.0).selection_bg(t.exact.accent.fade(0.28).into()).hint_color(if plain { rgb(0x757575) } else { t.muted });
        });
        if let Some(n) = self.name {
            e.label(n);
        }
        if !self.password {
            klein_look::found::field(e, self.text, self.hint.unwrap_or_else(|| signal(String::new())));
        }
        if let Some(h) = self.hint {
            e.hint(h);
        }
        if self.password {
            e.password();
        }
        if let Some(f) = self.submit {
            e.on_submit(move |t| f(&t.to_string()));
        }
        if let Some(f) = self.change {
            e.on_change(move |t| f(&t.to_string()));
        }
        if self.autofocus {
            e.autofocus();
            // Opened with a key, Hayai would select all of it. In a browser the caret is behind what is there.
            let (fresh, text) = (Cell::new(!self.selected), self.text);
            e.on_focus(move |on| {
                if on && fresh.replace(false) {
                    let end = text.peek().len();
                    e.editing().select(end..end);
                }
            });
        }
        if self.selected {
            e.editing().select(0..self.text.peek().len());
        }
        let (invalid, off) = (self.invalid, self.off);
        let secret = self.password;
        e.on_right_click(move |p| text_menu(e, secret, off.peek(), (p.wx, p.wy)));
        effect(move || {
            let bad = invalid.get();
            e.semantics(|s| s.invalid = bad);
        });
        if let Some(n) = self.lines {
            e.lines(n, u32::MAX);
            let high = window_size(this_window());
            effect(move || _ = e.max_h((high.get().1 * 0.5).max(64.0)));
        }
        if self.dress == Dress::Inline {
            return e;
        }
        if self.lines.is_none() {
            e.h(size::CONTROL_HEIGHT);
        }
        // The edge takes room in CSS, and none in Hayai.
        e.pad(11.0, 6.0).radius(size::CONTROL_RADIUS).bg(|| tokens().well);
        let (over, on) = (e.hovered(), e.focused());
        e.border(1.0, fading(move || box_edge(invalid.get(), on.get(), over.get() && !off.get())));
        e.opacity(move || if off.get() { size::DISABLED_OPACITY } else { 1.0 })
    }
}

/// What the right button offers in a field, the same as Klein's own menu for text. It takes the place of Hayai's, which
/// never comes back when it is opened from something built within `with_look`, as all dialogs are.
fn text_menu(field: El, secret: bool, off: bool, at: (f32, f32)) {
    let some = !field.editing().selected_text().is_empty();
    let all = !field.editing().buffer().text().is_empty();
    let entry = |name: &str, on: bool, command: EditCommand| {
        MenuItem::new(name, move || {
            // What is pasted goes to where the focus is.
            field.focus();
            field.editing().run(command);
        }).disabled(!on)
    };
    _ = Menu::new(At::Point(at.0, at.1), [
        Entry::Item(entry("Cut", some && !off && !secret, EditCommand::Cut)),
        Entry::Item(entry("Copy", some && !secret, EditCommand::Copy)),
        Entry::Item(entry("Paste", !off, EditCommand::Paste)),
        Entry::Separator,
        Entry::Item(entry("Select All", all, EditCommand::SelectAll)),
    ]).name("Edit text").open();
}

/// The edge of fields and of what looks like one.
pub(crate) fn box_edge(invalid: bool, focus: bool, hover: bool) -> Color {
    let t = tokens();
    if invalid && !focus {
        t.danger
    } else if focus {
        t.focus_ring
    } else if hover {
        t.exact.foreground.mix(0.20, t.exact.shade).into()
    } else {
        t.border
    }
}

/// A label over a control. A click on it puts the keyboard into `field`, which it also names.
pub fn labeled_field<M>(label: impl Prop<String, M>, field: El) -> El {
    let l = words(label, Type::UI.weight(450.0)).color(|| tokens().foreground);
    field.labelled_by(l);
    col().gap(6.0).children([l.on_event(move |e| {
        if matches!(e, Event::Up(_)) {
            field.focus();
        }
        matches!(e, Event::Down(_) | Event::Up(_))
    }), field])
}

/// A field to search with: a glass, the field, and what belongs to the search after it, such as a count and buttons.
pub fn search_field<M>(field: TextField, hint: impl Prop<String, M>, after: impl IntoIterator<Item = El>) -> (El, El) {
    let input = field.inline().centred().hint(hint).el().h(30.0).grow();
    let on = input.focused();
    let e = row().align(Align::Center).gap(2.0).min_h(size::CONTROL_HEIGHT).pad_each(12.0, 0.0, 5.0, 0.0).radius(size::RADIUS_MD).bg(|| tokens().well)
        .border(1.0, motion::eased(move || if on.get() { tokens().focus_ring } else { tokens().border }, motion::FAST, motion::EASE));
    let glass = row().pad_each(0.0, 0.0, 4.0, 0.0).shrink(0.0).child(klein_look::icon(icons::SEARCH, 14.0).color(|| tokens().muted));
    (e.child(glass).child(input).children(after), input)
}

/// The cross that empties a search, there while there is something in it.
pub fn clear_button<M>(name: impl Prop<String, M>, text: Signal<String>, field: El) -> El {
    let name = live(name, String::new());
    row().shrink(0.0).child_if(memo(move || !text.get().is_empty()), move || {
        IconButton::painted(name, |ink| klein_look::icon(icons::X, 14.0).color(ink)).size(Size::Sm).on_click(move || {
            text.set(String::new());
            field.focus();
        }).el().keep_focus()
    })
}
