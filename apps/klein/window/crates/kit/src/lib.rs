//! Klein's own controls, on plain Hayai elements: buttons, menus, dialogs, fields.
//!
//! Most start from a value, live or not, and end in an element: `Button::new("Save").variant(Variant::Primary).el()`. What
//! opens over the window ends in `open()` and is closed by what it does, by Escape or by a press beside it. A name for a
//! screen reader is set with Hayai's `label` or `labelled_by` on what comes out, unless the control asks for it.
//!
//! `examples/gallery.rs` draws all of them. `tests/boxes.rs` holds them against the boxes Electron lays out.

pub mod ambient;
mod base;
pub mod button;
pub mod choice;
pub mod choice_menu;
pub mod collapse;
pub mod copy;
pub mod dialog;
pub mod field;
pub mod menu;
pub mod orb;
pub mod place;
pub mod row;
pub mod scroll;
pub mod select;
pub mod show;
pub mod tooltip;

pub use base::*;
pub use button::*;
pub use choice::*;
pub use choice_menu::*;
pub use collapse::*;
pub use copy::*;
pub use dialog::*;
pub use field::*;
pub use menu::*;
pub use orb::{OrbState, orb};
pub use place::{At, Opened, Popover, Room};
pub use row::*;
pub use scroll::*;
pub use select::*;
pub use show::*;
pub use tooltip::Tip;
