//! Web pages the service draws (main/native-surfaces.ts), shown as pictures in the window.
//!
//! `Page` is one of them: its picture, its cursor and its state come in, pointer, keys and text go out. `Page::view` is the
//! element; a page can have a second one that lies over the first, as an enlarged visualization does. `visualization` and
//! `viz_board` are what a chat shows with them.

mod page;
mod theme;
mod tiles;
mod viz;

pub use page::{Page, key_code};
pub use theme::viz_theme;
pub use viz::{follow_theme, image_viewer, shown_item, site_card, visualization, viz_board, viz_figure};
