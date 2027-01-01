//! What floats: shadows, and frosted glass.

use crate::tokens::{Tokens, size, tokens};
use hayai::*;

/// `backdrop-filter: blur() saturate()`.
#[derive(Clone, Copy, PartialEq, Debug)]
pub struct Frost {
    pub blur: f32,
    pub saturation: f32,
}
/// `--frost`: menus and everything else that floats.
pub const FROST: Frost = Frost { blur: 28.0, saturation: 1.5 };
/// Behind a dialog the window goes out of focus.
pub const DEFOCUS: Frost = Frost { blur: 32.0, saturation: 1.2 };
/// The list and the side panel over a wallpaper.
pub const WALLPAPER: Frost = Frost { blur: 48.0, saturation: 1.5 };
/// The side panel as a sheet, or filling the window.
pub const SHEET: Frost = Frost { blur: 40.0, saturation: 1.3 };

impl Frost {
    /// Only out of focus.
    pub const fn blur(blur: f32) -> Frost {
        Frost { blur, saturation: 1.0 }
    }
    /// As Hayai draws it, with the element's background over it. CSS has no lit or bending rim.
    pub fn material(self, tint: Color) -> Material {
        Material { blur: self.blur, tint, saturation: self.saturation, refraction: 0.0, rim: 0.0 }
    }
}

/// Shadows in the order of the stylesheet, where the first is on top, for `El::shadows`.
pub fn stack(css: &[Shadow]) -> Vec<Shadow> {
    // Hayai puts the first on top as well, but the others in the order they come.
    css.iter().take(1).chain(css.iter().skip(1).rev()).copied().collect()
}

pub trait Surfaces {
    /// `box-shadow`, following the theme: `.cast(|t| t.elevation_2)`.
    fn cast<const N: usize>(self, shadows: impl Fn(&Tokens) -> [Shadow; N] + 'static) -> Self;
    /// `backdrop-filter` with a background over it, both following the theme. It goes in as the first child, so everything
    /// else in the element stands on it. Solid, without a blur, where people asked for less transparency.
    fn frosted(self, frost: Frost, radius: f32, tint: impl Fn(&Tokens) -> Color + 'static) -> Self;
    /// The ring around what has the keyboard, this far outside of the element.
    fn outline(self, radius: f32, offset: f32, on: impl Fn() -> bool + 'static) -> Self;
}

impl Surfaces for El {
    fn cast<const N: usize>(self, shadows: impl Fn(&Tokens) -> [Shadow; N] + 'static) -> El {
        self.shadows(move || stack(&shadows(&tokens())))
    }
    fn frosted(self, frost: Frost, radius: f32, tint: impl Fn(&Tokens) -> Color + 'static) -> El {
        // A layer of its own: glass is only given one of an element's shadows, and would blur those of its own element.
        let glass = col().fill().radius(radius);
        effect(move || {
            let t = tokens();
            let c = tint(&t);
            if t.solid { glass.material(Material { blur: 0.0, tint: t.popover, saturation: 1.0, refraction: 0.0, rim: 0.0 }) } else { glass.material(frost.material(c)) };
        });
        self.radius(radius).child(glass)
    }
    fn outline(self, radius: f32, offset: f32, on: impl Fn() -> bool + 'static) -> El {
        let out = -(offset + size::FOCUS_RING);
        let ring = move || if on() { tokens().focus_ring } else { Color::CLEAR };
        self.child(col().pin(Some(out), Some(out), Some(out), Some(out)).radius(radius - out).border(size::FOCUS_RING, ring))
    }
}

/// The surface of menus and popovers: frosted glass with a fine edge. Put what is in it in as children.
pub fn menu_surface() -> El {
    popover_surface(size::MENU_RADIUS)
}
/// The same with other corners.
pub fn popover_surface(radius: f32) -> El {
    col().cast(|t| t.popover_shadow).frosted(FROST, radius, |t| t.glass)
}
/// The surface of dialogs and of search: more solid than a menu, and more so on light ground. `part` is how much of it is
/// there: `DIALOG`, or `PAGE` for what one reads and sets things on.
pub fn dialog_surface(radius: f32, part: fn(&Tokens) -> f64) -> El {
    col()
        .cast(|t| [Shadow { color: t.glass_edge, x: 0.0, y: 0.0, blur: 0.0, spread: 1.0 }, t.elevation_4[0], t.elevation_4[1]])
        // Dialogs have no filter of their own: what is behind them is out of focus already.
        .bg(move || Color::from(if tokens().solid { tokens().exact.popover } else { tokens().exact.popover.fade(part(&tokens())) }))
        .radius(radius)
}
/// `.dialog` and `.palette`.
pub const DIALOG: fn(&Tokens) -> f64 = |t| if t.dark { 0.82 } else { 0.90 };
/// `.workspace`: settings.
pub const PAGE: fn(&Tokens) -> f64 = |_| 0.94;
