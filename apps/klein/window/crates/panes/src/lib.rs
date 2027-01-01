//! What the side panel shows that is a window of its own: documents, browser, terminal, computer.

mod annotate;
mod browser;
mod computer;
mod documents;
mod moves;
mod remote;
mod scroll;
mod terminal;
mod within;

use hayai::*;
use klein_app::App;

pub use annotate::Annotator;
pub use computer::paired_computer_access;
pub use remote::remote_screen;
pub use terminal::{machine_terminal, terminal};

/// The surface with this key of klein_model::panel_surfaces, if it is one of these kinds.
pub fn surface(app: App, key: &str) -> El {
    match key {
        "computer" => computer::computer(app),
        "document" => documents::documents(app),
        // Only the terminal of that tab. The command that runs above it is the side panel's.
        "run" => terminal(app, true),
        _ => match key.strip_prefix("browser:") {
            Some(_) => browser::browser(app, key),
            None => col(),
        },
    }
}
