//! The program Klein's service starts for its window: `src/main/native-window.ts` has the other end.

// On Windows a program that draws its own window has no console.
#![cfg_attr(windows, windows_subsystem = "windows")]

use std::process::exit;
use std::sync::Arc;

use hayai::{WindowOptions, post, quit, rgb, run};
use klein_app::{App, Keep};
use klein_wire::{Klein, SocketBridge};

/// The file the service keeps with the profile for what only the window knows, as a page has its `localStorage`.
const KEEP: &str = "KLEIN_WINDOW_KEEP";

fn main() {
    let bridge = match SocketBridge::from_environment() {
        Ok(bridge) => Arc::new(bridge),
        Err(error) => {
            eprintln!("Klein's window is started by Klein itself: {error}");
            exit(2);
        }
    };
    // Without the service there is nothing to show, and it starts the next window itself.
    bridge.on_closed(|| post(quit));
    let klein = Klein::over(bridge);
    let options = match klein.window_options().wait() {
        Ok(options) => options,
        Err(error) => {
            eprintln!("Klein's window was not told how to open: {error}");
            exit(1);
        }
    };
    let (dark, maximized) = (options.dark, options.maximized);
    let window = WindowOptions {
        title: "Klein".into(),
        app_id: "klein".into(),
        width: options.width.round() as u32,
        height: options.height.round() as u32,
        min_size: Some((options.min_width.round() as u32, options.min_height.round() as u32)),
        background: klein_window::color(&options.background).unwrap_or(rgb(if dark { 0 } else { 0xFF_FFFF })),
        decorations: false,
        traffic_lights: cfg!(target_os = "macos").then_some((16.0, 13.0)),
        // The service asks about chats that still work.
        confirm_close: true,
        ..WindowOptions::default()
    };
    run(window, move || {
        klein_look::choose(|choice| *choice = klein_look::Choice::klein(dark));
        let keep = std::env::var_os(KEEP).map_or_else(Keep::in_memory, Keep::in_file);
        let app = App::new(klein, keep);
        // The sign of the opening moves and sounds only in the real program: this comes before the welcome is built.
        klein_welcome::let_pigment_live();
        klein_welcome::draw_pet_icons(app);
        klein_window::connect_microphone(app);
        let root = klein_window::root(app);
        klein_window::host(app, root, maximized);
        app.start();
        root
    });
}
