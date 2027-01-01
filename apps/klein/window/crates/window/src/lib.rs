//! The window: its parts put together.

use hayai::*;
use klein_app::App;

/// Everything in Klein's window.
pub fn root(app: App) -> El {
    klein_look::install();
    let fixed = |e: El| e;
    row().fill().bg(|| klein_look::tokens().background).children([
        klein_look::watch_scale(),
        fixed(klein_list::sidebar(app)).w(280.0),
        col().grow().children([
            klein_thread::transcript(app, "").grow(),
            klein_composer::composer(app, ""),
        ]),
        klein_panel::side_panel(app),
        klein_settings::settings(app),
        klein_dialogs::layer(app),
        klein_welcome::welcome(app),
    ])
}
