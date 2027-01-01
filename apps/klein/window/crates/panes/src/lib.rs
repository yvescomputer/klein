//! What the side panel shows that is a window of its own: documents, browser, terminal, computer.

mod documents;
mod scroll;
mod within;

use hayai::*;
use klein_app::App;

/// The surface with this key of klein_model::panel_surfaces, if it is one of these kinds.
pub fn surface(app: App, key: &str) -> El {
    match key {
        "document" => documents::documents(app),
        _ => col(),
    }
}
