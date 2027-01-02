//! Text as the stylesheet sets it: size and line height in pixels, letter spacing in em.

use crate::{fonts, tokens::{forever, size}};
use hayai::*;
use std::cell::{Cell, OnceCell};

pub use crate::fonts::Face;

/// `letter-spacing` of the body, -0.003em of 13.5 px. It is inherited as this length, whatever the size of the text;
/// buttons and fields do not inherit it.
pub const BODY_TRACKING: f32 = -0.0405;

/// How a text is set.
#[derive(Clone, Copy, PartialEq, Debug)]
#[must_use]
pub struct Type {
    pub face: Face,
    /// In logical pixels.
    pub size: f32,
    /// 100 to 900.
    pub weight: f32,
    /// Letter spacing in em.
    pub tracking: f32,
    /// Line height in logical pixels.
    pub line: f32,
    pub italic: bool,
    /// Digits of equal width.
    pub tabular: bool,
}

impl Type {
    /// Regular text of this size in lines of this height, without letter spacing, as in buttons and fields.
    pub const fn new(size: f32, line: f32) -> Type {
        Type { face: Face::Sans, size, weight: 400.0, tracking: 0.0, line, italic: false, tabular: false }
    }
    /// What the body sets: 13.5 px in lines of 20.
    pub const UI: Type = Type::new(size::TEXT_UI, 20.0).body();
    /// Prose in a chat.
    pub const PROSE: Type = Type::new(size::TEXT_BODY, 23.0).body();
    pub const META: Type = Type::new(size::TEXT_META, 18.0).body();
    pub const MICRO: Type = Type::new(size::TEXT_MICRO, 16.0).body();
    pub const CODE: Type = Type::new(size::TEXT_CODE, 20.0).body().mono();

    /// With the letter spacing that text outside of buttons and fields inherits.
    pub const fn body(self) -> Type {
        Type { tracking: BODY_TRACKING / self.size, ..self }
    }
    pub const fn weight(self, weight: f32) -> Type {
        Type { weight, ..self }
    }
    /// In em.
    pub const fn tracking(self, tracking: f32) -> Type {
        Type { tracking, ..self }
    }
    pub const fn line(self, line: f32) -> Type {
        Type { line, ..self }
    }
    pub const fn mono(self) -> Type {
        Type { face: Face::Mono, ..self }
    }
    pub const fn italic(self) -> Type {
        Type { italic: true, ..self }
    }
    pub const fn tabular(self) -> Type {
        Type { tabular: true, ..self }
    }

    /// The font that puts it where Chromium does, at `scale` pixels per logical one.
    pub fn font(&self, scale: f32) -> Font {
        fonts::font_for(self.face, self.size, self.line, scale)
    }
    /// For what takes a whole style, such as `Painter::text` or a `Document`. Right for the scale there is now.
    pub fn style(&self, color: Color) -> TextStyle {
        TextStyle {
            font: self.font(scale().get()), size: self.size, weight: self.weight, italic: self.italic, tracking: self.tracking,
            line_height: self.line / self.size, tabular: self.tabular, color, ..Default::default()
        }
    }
    /// For a part of a `rich` text set otherwise. Only its font, size, weight, slant and spacing: lines belong to the whole.
    pub fn span(&self) -> SpanStyle {
        SpanStyle {
            font: Some(fonts::font_for(self.face, self.size, 20.0, 1.0)), size: Some(self.size), weight: Some(self.weight), italic: Some(self.italic),
            tracking: Some(self.tracking), ..Default::default()
        }
    }
    /// How far a line of it reaches up and down from the letters' foot, in logical pixels. Inline code has a line of its
    /// own in Chromium, so a line of prose with code in it is as high as the larger of both, above and below.
    pub fn reach(&self, scale: f32) -> (f32, f32) {
        let above = fonts::baseline(self.size, self.line, scale);
        (above / scale, self.line - above / scale)
    }
}

/// Loads Klein's fonts and makes them those of the app, smoothed in grey as in Klein. Call it first thing in the closure that
/// builds the window: Hayai runs that on a thread of its own, and how text is smoothed is kept there.
pub fn install() {
    set_ui_font(Type::UI.font(scale().peek()));
    set_text_smoothing(Some(Smoothing::Gray));
    // Chromium's box behind selected text.
    set_selection_look(SelectionLook { radius: Some(0.0), tight: true });
}

// ---- Pixels ----

/// Physical pixels per logical one, which decides where text is rounded to. `watch_scale` keeps it up to date.
pub fn scale() -> Signal<f32> {
    thread_local!(static SCALE: OnceCell<Signal<f32>> = const { OnceCell::new() });
    SCALE.with(|s| *s.get_or_init(|| forever(1.0)))
}
/// For when the scale is known before there is a window: text then stands right from the first frame.
pub fn set_scale(pixels: f32) {
    if pixels.is_finite() && pixels > 0.0 {
        scale().set(pixels);
    }
}

struct Watch;
impl Widget for Watch {
    fn measure(&mut self, _: &mut MeasureCx, _: f32) -> (f32, f32) {
        (0.0, 0.0)
    }
    fn paint(&mut self, cx: &mut PaintCx) {
        let now = cx.scale;
        // Not from in here: this is the middle of a frame.
        post(move || if scale().peek() != now { set_scale(now) });
    }
}

/// An element that takes no room and tells `scale` how many pixels the window it is in has, also when the window moves to
/// another screen or is zoomed. One belongs in every window.
pub fn watch_scale() -> El {
    widget(Watch).pin(Some(0.0), Some(0.0), None, None).size(1.0, 1.0)
}

// ---- Elements ----

/// Sets a text, a rich text or a field. Colour, alignment and the like are set on the element as always.
pub trait Typed {
    fn typed<M>(self, t: impl Prop<Type, M>) -> Self;
}

impl Typed for El {
    #[track_caller]
    fn typed<M>(self, t: impl Prop<Type, M>) -> El {
        let now = std::rc::Rc::new(Cell::new(None::<Type>));
        let last = now.clone();
        t.bind(move |t: Type| {
            let old = now.replace(Some(t));
            if old == Some(t) {
                return;
            }
            self.font(t.size, t.weight).line_height(t.line / t.size).tracking(t.tracking).family(t.font(scale().peek()));
            // These two can only be turned on, and nothing in Klein turns them off again.
            if t.italic {
                self.italic();
            }
            if t.tabular {
                self.tabular();
            }
        });
        effect(move || {
            let s = scale().get();
            if let Some(t) = last.get() {
                self.family(t.font(s));
            }
        });
        self
    }
}

/// A text, set.
pub fn words<M>(s: impl Prop<String, M>, t: Type) -> El {
    crate::found::found(s).typed(t)
}

/// Parts of one line with room between them, `first` after the first and 10 after the others. `between` is heard there.
pub fn parted<'a>(parts: impl IntoIterator<Item = &'a str>, (between, first): (&str, f32), t: Type, ink: impl Fn() -> Color + Copy + 'static) -> El {
    let line = parts.into_iter().enumerate().fold(Rich::new(), |line, (i, part)| {
        let room = SpanStyle { object: Some((if i == 1 { first } else { 10.0 }, 1.0)), ..SpanStyle::default() };
        if i == 0 { line } else { line.span(between, room) }.span(part, SpanStyle::default())
    });
    rich(line).typed(t).color(ink).one_line().ellipsis(Ellipsis::End).min_w(0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A line of prose with inline code in it is 23.5 points high in Electron at two pixels per point, and 23 without.
    #[cfg(target_os = "linux")]
    #[test]
    fn code_makes_a_line_of_prose_higher() {
        let (prose, code) = (Type::PROSE.reach(2.0), Type::new(12.32, 23.0).mono().reach(2.0));
        assert_eq!(prose.0 + prose.1, 23.0);
        assert_eq!(prose.0.max(code.0) + prose.1.max(code.1), 23.5);
    }
}
