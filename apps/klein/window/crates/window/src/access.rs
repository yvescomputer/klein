//! Who else is using this computer, above every chat, with a way to end it.

use hayai::*;
use klein_app::App;

pub fn access(app: App) -> El {
    col().shrink(0.0).children([klein_panes::paired_computer_access(app), klein_machines::remote_access(app)])
}
