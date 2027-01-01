//! Draws a terminal's cells.

use std::rc::Rc;

use alacritty_terminal::grid::Dimensions;
use alacritty_terminal::index::{Column, Line, Point};
use alacritty_terminal::selection::SelectionRange;
use alacritty_terminal::term::cell::{Cell as Letter, Flags};
use alacritty_terminal::term::{Term, TermMode};
use alacritty_terminal::vte::ansi::{Color as Named, CursorShape, NamedColor};
use hayai::*;
use klein_look::Type;

use super::screen::{HIGH, Outbox, Palette, Screen};

pub const LETTERS: Type = Type::new(13.0, HIGH).mono();
/// Bold, as `fontWeightBold` says.
const BOLD: f32 = 650.0;

/// How a cell is drawn. Cells beside each other with the same one are drawn together.
#[derive(Clone, Copy, PartialEq)]
struct Ink {
    text: Color,
    behind: Option<Color>,
    bold: bool,
    italic: bool,
    under: Option<(Under, Option<Color>)>,
    struck: bool,
}

#[derive(Clone, Copy, PartialEq)]
enum Under {
    Line,
    Double,
    Wave,
    Dots,
    Dashes,
}

pub struct Cells {
    pub screen: Rc<Screen>,
    pub palette: Palette,
    /// A cell's width, in logical pixels.
    pub wide: f32,
    pub focused: bool,
    /// Between two blinks the cursor isn't there.
    pub lit: bool,
    /// What an input method holds, at the cursor.
    pub composing: String,
    /// The address under the pointer.
    pub link: Option<String>,
    /// Told when the letters turn out to be this wide.
    pub measured: Signal<f32>,
}

impl Widget for Cells {
    fn measure(&mut self, _: &mut MeasureCx, _: f32) -> (f32, f32) {
        (0.0, 0.0)
    }

    fn paint(&mut self, cx: &mut PaintCx) {
        const MANY: usize = 32;
        let wide = cx.text(&"W".repeat(MANY), &LETTERS.style(rgb(0)), &[], f32::INFINITY).width / cx.scale / MANY as f32;
        let told = self.measured;
        if (untrack(|| told.peek()) - wide).abs() > 0.001 {
            post(move || told.set(wide));
        }
        let term = self.screen.term.borrow();
        let back = term.grid().display_offset() as i32;
        let chosen = term.selection.as_ref().and_then(|selection| selection.to_range(&term));
        let cursor = self.cursor(&term);
        let k = cx.scale;
        let (left, top) = (cx.rect.x, cx.rect.y);
        // The ground of the panel may be tinted, that of the letters is not.
        cx.draw_box(Rect { x: left, y: top, w: cx.rect.w, h: term.screen_lines() as f32 * HIGH * k }, self.palette.ground, 0.0);
        for row in 0..term.screen_lines() as i32 {
            let line = Line(row - back);
            let y = top + row as f32 * HIGH * k;
            let at = |col: usize| left + col as f32 * self.wide * k;
            let (mut run, mut began, mut ink) = (String::new(), 0, None::<Ink>);
            let mut col = 0;
            while col < term.columns() {
                let cell = &term.grid()[line][Column(col)];
                let cells = if cell.flags.contains(Flags::WIDE_CHAR) { 2 } else { 1 };
                let here = self.ink(cell, Point::new(line, Column(col)), chosen.as_ref(), cursor, term.colors());
                let plain = cells == 1 && cell.c.is_ascii() && cell.zerowidth().is_none();
                if ink != Some(here) || !plain {
                    if let Some(ink) = ink.take() {
                        draw(cx, &run, ink, at(began), y, at(col) - at(began), self.wide);
                    }
                    run.clear();
                    (began, ink) = (col, Some(here));
                }
                run.push(if cell.c == '\t' || cell.c.is_control() { ' ' } else { cell.c });
                if !plain {
                    run.extend(cell.zerowidth().into_iter().flatten());
                    draw(cx, &run, here, at(col), y, at(col + cells) - at(col), self.wide);
                    run.clear();
                    (began, ink) = (col + cells, None);
                }
                col += cells;
            }
            if let Some(ink) = ink {
                draw(cx, &run, ink, at(began), y, at(col) - at(began), self.wide);
            }
        }
        if let Some((point, shape)) = cursor {
            let cells = if term.grid()[point].flags.contains(Flags::WIDE_CHAR) { 2.0 } else { 1.0 };
            let (x, y) = (left + point.column.0 as f32 * self.wide * k, top + (point.line.0 + back) as f32 * HIGH * k);
            let (w, h, thin) = (cells * self.wide * k, HIGH * k, k.round().max(1.0));
            let mut part = |x, y, w, h| cx.draw_box(Rect { x, y, w, h }, self.palette.cursor, 0.0);
            match shape {
                CursorShape::HollowBlock => {
                    part(x, y, w, thin);
                    part(x, y + h - thin, w, thin);
                    part(x, y + thin, thin, h - 2.0 * thin);
                    part(x + w - thin, y + thin, thin, h - 2.0 * thin);
                }
                CursorShape::Beam => part(x, y, thin, h),
                CursorShape::Underline => part(x, y + h - thin, w, thin),
                _ => {}
            }
            if !self.composing.is_empty() {
                let set = cx.text(&self.composing, &LETTERS.style(self.palette.text), &[], f32::INFINITY);
                cx.draw_box(Rect { x, y, w: set.width, h }, self.palette.ground, 0.0);
                cx.draw_text(&set, self.palette.text, &[], x, y);
                cx.draw_box(Rect { x, y: y + h - thin, w: set.width, h: thin }, self.palette.text, 0.0);
            }
        }
    }

    fn semantics(&mut self, s: &mut Semantics) {
        let (text, caret) = self.screen.words();
        s.text = Some(Box::new(TextContent { text, anchor: caret, caret, multiline: true, ..TextContent::default() }));
    }
}

impl Cells {
    /// Where the cursor is drawn, and how, if at all.
    fn cursor(&self, term: &Term<Outbox>) -> Option<(Point, CursorShape)> {
        if !self.screen.met.get() || !term.mode().contains(TermMode::SHOW_CURSOR) {
            return None;
        }
        let mut point = term.grid().cursor.point;
        if term.grid()[point].flags.contains(Flags::WIDE_CHAR_SPACER) && point.column.0 > 0 {
            point.column -= 1;
        }
        let style = term.cursor_style();
        let shape = match style.shape {
            CursorShape::Hidden => return None,
            _ if !self.focused => CursorShape::HollowBlock,
            _ if style.blinking && !self.lit => return None,
            shape => shape,
        };
        // Scrolled out of sight below.
        (point.line.0 + (term.grid().display_offset() as i32) < term.screen_lines() as i32).then_some((point, shape))
    }

    fn ink(&self, cell: &Letter, at: Point, chosen: Option<&SelectionRange>, cursor: Option<(Point, CursorShape)>, own: &alacritty_terminal::term::color::Colors) -> Ink {
        let (flags, p) = (cell.flags, &self.palette);
        let bold = flags.contains(Flags::BOLD);
        let color = |of: Named, bright: bool| -> Option<Color> {
            let set = |at: usize| own[at].map(|c| rgb(u32::from(c.r) << 16 | u32::from(c.g) << 8 | u32::from(c.b)));
            match of {
                Named::Spec(c) => Some(rgb(u32::from(c.r) << 16 | u32::from(c.g) << 8 | u32::from(c.b))),
                Named::Indexed(at) => {
                    let at = if bright && at < 8 { at + 8 } else { at };
                    Some(set(usize::from(at)).unwrap_or_else(|| p.number(at)))
                }
                Named::Named(name) => match name as usize {
                    at @ 0..16 => {
                        let at = if bright && at < 8 { at + 8 } else { at };
                        Some(set(at).unwrap_or_else(|| p.number(at as u8)))
                    }
                    at if name == NamedColor::Foreground || name == NamedColor::Background => set(at),
                    _ => None,
                },
            }
        };
        // Bold letters are bright ones too.
        let (mut text, mut behind) = (color(cell.fg, bold).unwrap_or(p.text), color(cell.bg, false));
        if flags.contains(Flags::INVERSE) {
            (text, behind) = (behind.unwrap_or(p.ground), Some(text));
        }
        if flags.contains(Flags::DIM) {
            text = text.a(0.5);
        }
        if chosen.is_some_and(|range| range.contains(at)) {
            behind = Some(over(p.selected, p.ground));
        }
        if cursor == Some((at, CursorShape::Block)) {
            (text, behind) = (p.under, Some(p.cursor));
        }
        if flags.contains(Flags::HIDDEN) {
            text = Color::CLEAR;
        }
        let line = cell.underline_color().and_then(|of| color(of, false));
        let under = match flags & Flags::ALL_UNDERLINES {
            Flags::UNDERLINE => Some(Under::Line),
            Flags::DOUBLE_UNDERLINE => Some(Under::Double),
            Flags::UNDERCURL => Some(Under::Wave),
            Flags::DOTTED_UNDERLINE => Some(Under::Dots),
            Flags::DASHED_UNDERLINE => Some(Under::Dashes),
            _ => None,
        };
        let under = match cell.hyperlink() {
            // Linked text has dashes under it, and a line while the pointer is on it.
            Some(link) if self.link.as_deref() == Some(link.uri()) => Some(Under::Line),
            Some(_) => under.or(Some(Under::Dashes)),
            None => under,
        };
        Ink { text, behind, bold, italic: flags.contains(Flags::ITALIC), under: under.map(|under| (under, line)), struck: flags.contains(Flags::STRIKEOUT) }
    }
}

/// A colour with some of `ground` showing through it.
fn over(color: Color, ground: Color) -> Color {
    let part = |c: Color, shift: u32| (c.0 >> shift & 255) as f32;
    let alpha = part(color, 24) / 255.0;
    let mix = |shift: u32| ((part(color, shift) * alpha + part(ground, shift) * (1.0 - alpha)).round() as u32) << shift;
    Color(mix(0) | mix(8) | mix(16) | 255 << 24)
}

fn draw(cx: &mut PaintCx, text: &str, ink: Ink, x: f32, y: f32, w: f32, wide: f32) {
    let (k, h) = (cx.scale, HIGH * cx.scale);
    if let Some(color) = ink.behind {
        cx.draw_box(Rect { x, y, w, h }, color, 0.0);
    }
    if text.trim().is_empty() && ink.under.is_none() && !ink.struck {
        return;
    }
    let kind = Type { weight: if ink.bold { BOLD } else { 400.0 }, italic: ink.italic, ..LETTERS };
    let set = cx.text(text, &kind.style(ink.text), &[], f32::INFINITY);
    let foot = set.baseline;
    cx.draw_text(&set, ink.text, &[], x, y);
    let thin = k.round().max(1.0);
    let mut line = |x: f32, y: f32, w: f32, color: Color| cx.draw_box(Rect { x, y, w, h: thin }, color, 0.0);
    if let Some((under, color)) = ink.under {
        let (color, y) = (color.unwrap_or(ink.text), y + foot + 2.0 * k);
        match under {
            Under::Line => line(x, y, w, color),
            Under::Double => {
                line(x, y, w, color);
                line(x, y + 2.0 * thin, w, color);
            }
            Under::Dots | Under::Dashes | Under::Wave => {
                let step = match under {
                    Under::Dots => 2.0 * thin,
                    Under::Dashes => wide * k / 2.0,
                    _ => wide * k / 4.0,
                };
                for at in 0..(w / step).round() as usize {
                    let (x, up) = (x + at as f32 * step, at % 2 == 1);
                    match under {
                        // Two up and two down in each cell.
                        Under::Wave => line(x, if up { y - thin } else { y + thin / 2.0 }, step, color),
                        Under::Dots => line(x, y, thin, color),
                        _ => line(x, y, step * 0.6, color),
                    }
                }
            }
        }
    }
    if ink.struck {
        line(x, y + foot - 4.0 * k, w, ink.text);
    }
}
