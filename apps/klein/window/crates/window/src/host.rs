//! The window as the service sees it: what it says of itself, and what it is told to do.

use hayai::*;
use klein_app::App;
use klein_wire::{WindowCommand, WindowState};

/// Keeps the service told of the window `root` is in, and does what the service asks of it. `maximized`: as it was when
/// the window last closed.
pub fn host(app: App, root: El, maximized: bool) {
    let klein = app.klein().clone();
    let size = root.measured();
    let states = signal(None::<WindowState>);
    let said = klein.clone();
    let asked = signal(maximized);
    effect(move || {
        let (wide, high) = size.get();
        let Some(window) = root.window().filter(|_| wide > 0.0 && high > 0.0) else { return };
        let state = window_state(window).get();
        // Once it is there: no desktop can open one maximized.
        if asked.peek() && !state.maximized {
            request(Request::ToggleMaximize(window));
        }
        asked.set(false);
        untrack(|| {
            if app.focused.peek() != state.active {
                app.window_focus(state.active);
            }
            if !app.visible.peek() {
                app.window_visible(true);
            }
        });
        // The service counts in the pixels of the desktop, which the zoom does not change.
        let zoom = zoom().get();
        let scale = f64::from(klein_look::scale().get() / zoom);
        let now = WindowState {
            x: None,
            y: None,
            width: f64::from((wide * zoom).round()),
            height: f64::from((high * zoom).round()),
            maximized: state.maximized,
            minimized: false,
            focused: state.active,
            visible: true,
            scale,
        };
        app.window_scale.set(scale);
        if states.peek().as_ref() != Some(&now) {
            said.window_state(&now);
            states.set(Some(now));
        }
    });
    // Asked to close, by the desktop or by a key: whoever still works is asked about first, by the service.
    root.on_event(move |event| {
        let closes = matches!(event, Event::CloseRequest);
        if closes {
            app.close_window();
        }
        closes
    });
    // They come in on the connection's thread.
    let inbox = mailbox(move |command| told(app, root, command));
    klein.on_window_command(move |command| inbox.send(command)).keep();
}

fn told(app: App, root: El, command: WindowCommand) {
    let Some(window) = root.window() else { return };
    match command {
        WindowCommand::Show | WindowCommand::Focus | WindowCommand::Restore => request(Request::Activate(window)),
        WindowCommand::Maximize if !window_state(window).peek().maximized => request(Request::ToggleMaximize(window)),
        WindowCommand::Appearance { background, dark } => {
            app.prefers_dark.set(dark);
            if let Some(color) = color(&background) {
                set_background(window, color);
            }
        }
        _ => {}
    }
}

/// `#rrggbb`.
pub fn color(hex: &str) -> Option<Color> {
    let hex = hex.strip_prefix('#').filter(|hex| hex.len() == 6)?;
    u32::from_str_radix(hex, 16).ok().map(rgb)
}
