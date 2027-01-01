//! The window: its parts put together.

use hayai::*;
use klein_app::App;

/// Everything in Klein's window.
pub fn root(app: App) -> El {
    klein_look::install();
    let size = window_size(this_window());
    effect(move || app.window_width.set(f64::from(size.get().0)));
    let fixed = |e: El| e;
    row().fill().bg(|| klein_look::tokens().background).children([
        col().fill().click_through().bg(|| { let t = klein_look::tokens(); Fill::radial((0.68, -0.34), (0.8, 0.9), &[(0.0, t.lamp), (1.0, t.lamp.a(0.0))]) }),
        col().fill().click_through().bg(|| { let t = klein_look::tokens(); Fill::radial((0.12, 1.28), (0.7, 0.7), &[(0.0, t.lamp_below), (1.0, t.lamp_below.a(0.0))]) }),
        klein_look::watch_scale(),
        fixed(klein_list::sidebar(app)).w(280.0),
        col().grow().children([
            row().size(28.0, 28.0).label("Show side panel").role(Role::Button).on_click(move || app.toggle_panel()),
            klein_thread::transcript(app, "").grow(),
            klein_composer::composer(app, ""),
        ]),
        klein_panel::side_panel(app),
        klein_settings::settings(app),
        klein_dialogs::layer(app),
        klein_welcome::welcome(app),
    ])
}
