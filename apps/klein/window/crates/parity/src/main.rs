//! Holds the window against Electron's pictures and layout.

use klein_app::App;

fn main() -> std::process::ExitCode {
    klein_parity::main(|stage| {
        // What counts from now ("24m ago", the greeting) says what it said in Electron.
        klein_model::time::pin_clock(Some(stage.clock.loaded));
        let app = App::demo_with((!stage.panels.is_empty()).then_some(stage.panels), stage.workflow());
        klein_model::time::pin_clock(Some(stage.clock.now));
        let dark = stage.dark;
        klein_look::choose(move |choice| choice.dark = dark);
        stage.on_command(move |name| {
            if let Ok(command) = serde_json::from_value(name.into()) {
                app.menu_command(command);
            }
        });
        klein_window::root(app)
    })
}
