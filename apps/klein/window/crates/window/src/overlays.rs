//! What lies over the whole window: Settings, the dialogs and the welcome, each with what other crates draw in it.

use std::rc::Rc;

use hayai::*;
use klein_app::App;
use klein_dialogs::Parts;

pub fn lay(app: App, body: El) {
    klein_machines::draw_terminals_with(|app, place| {
        let close = place.close;
        klein_panes::machine_terminal(app, &place.computer, &place.label.peek(), place.expanded, move || close())
    });
    klein_machines::draw_screens_with(|app, place| {
        let close = place.close;
        klein_panes::remote_screen(app, &place.computer, place.label, place.handoff, place.expanded, move || close())
    });
    let parts = Parts { paired_access: Rc::new(|app| Some(klein_machines::paired_access(app))), changes: Rc::new(klein_panel::link_changes) };
    body.child(klein_settings::settings(app));
    body.child(klein_dialogs::layer_with(app, parts));
    // Over all of them: it is there before anything else can be done.
    body.child(klein_welcome::welcome(app).z(250));
}
