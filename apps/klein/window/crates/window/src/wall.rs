//! The picture or colour people put behind the window, and what stands on it.

use hayai::*;
use klein_app::App;
use klein_app::presets::backdrop_active;
use klein_look::tokens;

pub fn has_wall(app: App) -> bool {
    app.settings.with(|settings| backdrop_active(&settings.backdrop))
}
/// On glass the quiet grey is one step stronger: what is behind it is not ours to choose.
pub fn muted(app: App) -> Color {
    if has_wall(app) { tokens().secondary } else { tokens().muted }
}
/// How much of the ground is in the glass of the list. Dark text over a picture needs far more of it than light text does.
pub fn glass() -> Color {
    let t = tokens();
    if t.solid { t.background } else { klein_look::fade(t.background, if t.dark { 0.66 } else { 0.84 }) }
}
