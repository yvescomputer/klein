//! The composer, its docks and menus, and the start of a new chat.

use hayai::*;
use klein_app::App;

mod state;
mod vim;

/// The composer and what docks on it.
pub fn composer(_app: App, _tab: &str) -> El {
    col()
}

/// A new chat: the greeting, the composer and its tray.
pub fn start(_app: App, _tab: &str) -> El {
    col()
}
