//! The welcome, help, and the backgrounds behind the window.

mod account_step;
mod accounts;
mod onboarding;
mod parts;
mod pigment;
pub mod setup;

use hayai::*;
use klein_app::App;

pub use onboarding::editor_options;
pub use accounts::{AccountList, account_list, account_rows, accounts_search, switching_row};

/// The welcome, while it is shown.
pub fn welcome(app: App) -> El {
    let shown = memo(move || app.onboarding.with(Option::is_some));
    col()
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .visible(shown)
        .child_if(shown, move || onboarding::onboarding(app))
}

/// The picture or colour behind everything.
pub fn backdrop(_app: App) -> El {
    col()
}
