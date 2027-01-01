//! Web pages drawn by the service and shown in the window.

use hayai::*;
use klein_app::App;

/// A visualization in the transcript of `tab`, by the id of its timeline item.
pub fn visualization(_app: App, _tab: &str, _item: &str) -> El {
    col()
}
