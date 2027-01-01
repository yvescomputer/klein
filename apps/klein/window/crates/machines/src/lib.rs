//! Settings pages about other places: machines, phones, accounts, tools and MCP, sites.

use hayai::*;
use klein_app::App;

/// The page of Settings with this section id, if it is one of these.
pub fn page(_app: App, _section: &str) -> El {
    col()
}
