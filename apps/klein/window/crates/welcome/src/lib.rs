//! The welcome, help, and the backgrounds behind the window.

use hayai::*;
use klein_app::App;

/// The welcome, while it is shown.
pub fn welcome(_app: App) -> El {
    col()
}

/// The picture or colour behind everything.
pub fn backdrop(_app: App) -> El {
    col()
}
