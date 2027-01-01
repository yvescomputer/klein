//! Search, find, pickers, project settings and the other dialogs.
//!
//! `layer(app)` is all a window needs: it shows each of them while the app says it is open, and takes no room itself.
//! Two are for other parts to use: `find::FindBar` over a transcript, and `image::view_image` for a picture at full size.

mod asks;
mod common;
pub mod find;
mod palette;

use hayai::*;
use klein_app::App;

/// Every dialog but Settings, each while it is open.
pub fn layer(app: App) -> El {
    palette::watch(app);
    asks::watch(app);
    col()
}
