//! The welcome, help, and the backgrounds behind the window.

mod account_step;
mod accounts;
mod backdrop;
mod onboarding;
mod parts;
mod pets;
mod pigment;
mod pixels;
pub mod setup;

use hayai::*;
use klein_app::App;

pub use backdrop::{backdrop, backdrop_thumbnail, has_backdrop};
pub use onboarding::editor_options;
pub use pigment::let_pigment_live;
pub use pets::{Perch, Sprite, composer_pet, draw_pet_icons, list_pet, pet_icon, pet_sprite, pointer_in};
pub use accounts::{AccountList, account_list, account_rows, accounts_search, switching_row};

/// The welcome, while it is shown.
pub fn welcome(app: App) -> El {
    let shown = memo(move || app.onboarding.with(Option::is_some));
    col()
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .visible(shown)
        .child_if(shown, move || onboarding::onboarding(app))
}

/// The pigment's own parts, for holding them against Electron's outside of a window.
#[doc(hidden)]
pub mod living {
    pub use crate::pigment::{ANY_CARD, bed::Bed, scene::{Chance, Scene, Step}, sound::{Cue, Score}, tape::Tape};
}
