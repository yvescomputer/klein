//! Search, find, pickers, project settings and the other dialogs.

mod common;
pub mod find;

use hayai::*;
use klein_app::App;

/// Every dialog but Settings, each while it is open.
pub fn layer(_app: App) -> El {
    col()
}
