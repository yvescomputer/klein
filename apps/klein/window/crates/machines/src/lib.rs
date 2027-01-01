//! Settings pages about other places: machines, phones, accounts, tools and MCP, sites. Also the dialogs and lists elsewhere in
//! the window that show the same: remote access, commands on other computers, the switch in the toolbar.

mod access;
mod accounts;
mod common;
mod inside;
mod job;
mod machines;
mod mcp_host;
mod mobile;
mod servers;
mod sites;
mod switcher;
mod terminal;
mod tools;

use hayai::*;
use klein_app::{App, SettingsTarget};

pub use access::{access_line, remote_access};
pub use accounts::{AccountList, account_rows, accounts, switching_row};
pub use job::{remote_job_dialog, remote_jobs, worktree_changes};
pub use machines::{MachinesPlace, machines};
pub use mobile::{mobile_attention, mobile_dialog, mobile_status_text};
pub use switcher::workspace_switcher;
pub use terminal::{DrawScreen, DrawTerminal, ScreenPlace, TerminalPlace, TerminalView, console, draw_screens_with, draw_terminals_with, expand_button};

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
fn request_of(app: App) -> Signal<u64> {
    memo(move || app.settings_target.with(|t| match t {
        SettingsTarget::Machine { request, .. } | SettingsTarget::Account { request, .. } => *request,
        SettingsTarget::Section(_) => 0,
    }))
}

/// The dialogs that open from anywhere in the window. Call it once, in the window's root.
pub fn layer(app: App) {
    let (mobile, job) = (signal(None::<Overlay>), signal(None::<Overlay>));
    effect(move || {
        let first = app.mobile_open.get();
        untrack(|| match (first, mobile.peek()) {
            (Some(first), None) => mobile.set(Some(mobile_dialog(app, first, move || {
                mobile.set(None);
                app.mobile_open.set(None);
            }))),
            (None, Some(open)) => open.close(),
            _ => {}
        });
    });
    effect(move || {
        let id = app.remote_job.get();
        untrack(|| {
            if let Some(open) = job.peek() {
                job.set(None);
                open.close();
            }
            let Some(id) = id else { return };
            let of = id.clone();
            job.set(Some(remote_job_dialog(app, &id, move || {
                if app.remote_job.peek().as_ref() == Some(&of) {
                    job.set(None);
                    app.remote_job.set(None);
                }
            })));
        });
    });
}
