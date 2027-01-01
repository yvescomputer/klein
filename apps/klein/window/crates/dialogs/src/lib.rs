//! Search, find, pickers, project settings and the other dialogs.
//!
//! `layer(app)` is all a window needs: it shows each of them while the app says it is open, and takes no room itself.
//! Two are for other parts to use: `find::FindBar` over a transcript, and `image::view_image` for a picture at full size.

mod asks;
mod backgrounds;
mod common;
pub mod find;
mod folders;
mod import;
mod palette;
mod project;
pub mod project_icon;
mod worktrees;

use hayai::*;
use klein_app::App;

/// Every dialog but Settings, each while it is open.
pub fn layer(app: App) -> El {
    palette::watch(app);
    asks::watch(app);
    backgrounds::watch(app);
    folders::watch(app);
    import::watch(app);
    project::watch(app);
    worktrees::watch(app);
    col()
}
