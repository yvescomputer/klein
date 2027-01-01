//! Search, find, pickers, project settings and the other dialogs.
//!
//! `layer(app)` is all a window needs: it shows each of them while the app says it is open, and takes no room itself.
//! Two are for other parts to use: `find::FindBar` over a transcript, and `image::view_image` for a picture at full size.

mod asks;
mod backgrounds;
mod common;
pub mod find;
mod folders;
pub mod image;
mod import;
mod job;
mod moving;
mod palette;
mod phone;
mod project;
mod qr;
pub mod project_icon;
mod worktrees;

mod common;
pub mod find;

use hayai::*;
use klein_app::App;
use klein_wire::WorkspaceLink;
use std::rc::Rc;

/// What a worktree on another computer changed. The last is called once it was thrown away.
pub type Changes = Rc<dyn Fn(App, Signal<WorkspaceLink>, Signal<String>, Option<Rc<dyn Fn()>>) -> El>;

/// What two of the dialogs show that belongs to other crates.
#[derive(Clone)]
pub struct Parts {
    /// What paired devices may do here, in the dialog that pairs them. Each of its rows takes the 12 above it itself, so that
    /// one that isn't there leaves no gap.
    pub paired_access: Rc<dyn Fn(App) -> Option<El>>,
    /// What a command on another computer changed: the worktree, the name of its computer, and what to do once it is gone.
    pub changes: Changes,
}
impl Default for Parts {
    fn default() -> Parts {
        Parts { paired_access: Rc::new(|_| None), changes: Rc::new(|_, _, _, _| col()) }
    }
}

/// Every dialog but Settings, each while it is open.
pub fn layer(app: App) -> El {
    layer_with(app, Parts::default())
}
/// The same, with what other crates have for them.
pub fn layer_with(app: App, parts: Parts) -> El {
    palette::watch(app);
    asks::watch(app);
    backgrounds::watch(app);
    folders::watch(app);
    import::watch(app);
    job::watch(app, parts.clone());
    moving::watch(app);
    phone::watch(app, parts);
    project::watch(app);
    worktrees::watch(app);
    col()
}
