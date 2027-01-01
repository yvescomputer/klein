//! What the side panel shows that is a window of its own: documents, browser, terminal, computer.

use hayai::*;
use klein_app::App;

/// The surface with this key of klein_model::panel_surfaces, if it is one of these kinds.
pub fn surface(_app: App, _key: &str) -> El {
    col()
}
