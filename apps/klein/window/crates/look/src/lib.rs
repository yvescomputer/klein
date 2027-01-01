//! Klein's colours, type, icons and motion, from the stylesheets.
//!
//! * `tokens()`: the colours and shadows of the theme that is on. In a property they repaint when it changes.
//! * `size`: lengths, which are the same in every theme.
//! * `Type` and `words`: text that stands where Chromium puts it. Call `install` first in what builds the window, and put
//!   `watch_scale` into each.
//! * `icons`, `marks`: Klein's icons, and the logos of agents and editors.
//! * `motion`: times and curves, and how things come into view.
//! * `surface`: shadows and frosted glass.
//! * `found`: what a search on a page finds and marks.

pub mod color;
mod fonts;
pub mod found;
mod generated {
    pub mod actions;
    pub mod icons;
    pub mod marks;
    pub mod themes;
}
pub mod icons;
pub mod marks;
pub mod motion;
pub mod surface;
pub mod themes;
mod tokens;
mod typeset;

pub use color::{Lab, fade, mix};
pub use fonts::{extent, sixty_fourths};
pub use icons::icon;
pub use themes::{Mode, Palette, Theme};
pub use tokens::{Choice, Colors, Tokens, apply_theme, choice, choose, kept_theme, on_glass, on_glass_while, restore_theme, size, tokens, tokens_signal};
pub use typeset::{BODY_TRACKING, Face, Type, Typed, install, parted, scale, set_scale, watch_scale, words};
