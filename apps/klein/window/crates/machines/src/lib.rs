//! Settings pages about other places: machines, phones, accounts, tools and MCP, sites. Also the lists
//! elsewhere in the window that show the same: remote access, and commands on other computers. Their dialogs are in
//! `klein-dialogs`.

mod access;
mod accounts;
mod common;
mod inside;
mod job;
mod machines;
mod mcp_host;
mod servers;
mod sites;
mod terminal;
mod tools;

use hayai::*;
use klein_app::{App, SettingsTarget};

pub use access::{access_line, remote_access};
pub use accounts::{AccountList, account_rows, accounts, switching_row};
pub use job::remote_jobs;
pub use machines::{MachinesPlace, machines};
pub use terminal::{DrawScreen, DrawTerminal, ScreenPlace, TerminalPlace, draw_screens_with, draw_terminals_with};

/// The page of Settings with this section id, if it is one of these. Without the room around it, which is that of Settings.
pub fn page(app: App, section: &str) -> El {
    page_in(app, section, MachinesPlace::new())
}
/// The same, where Settings reveals fields its search found and makes room for a terminal.
pub fn page_in(app: App, section: &str, place: MachinesPlace) -> El {
    match section {
        // Asking for a computer or an account again starts the page anew.
        "machines" => col().grow().swap(request_of(app), move |_: u64| machines(app, place)),
        "accounts" => col().swap(request_of(app), move |_: u64| accounts(app)),
        "tools" => tools::tools(app),
        _ => col(),
    }
}
/// The last thing asked for. It is forgotten as Settings close, and the page that is just going must not be built again then.
fn request_of(app: App) -> Signal<u64> {
    let last = std::cell::Cell::new(0);
    memo(move || {
        app.settings_target.with(|t| if let SettingsTarget::Machine { request, .. } | SettingsTarget::Account { request, .. } = t { last.set(*request) });
        last.get()
    })
}

/// What paired devices may do here, for the dialog that pairs them. Each row takes the 12 above it itself.
pub fn paired_access(app: App) -> El {
    access::paired_rows(access::Access::new(app), access::Place::Dialog)
}
