//! The picture or colour people put behind the window, and what stands on it.

use hayai::*;
use klein_app::App;
use klein_app::presets::backdrop_active;
use klein_look::surface::Frost;
use klein_look::{size, tokens};
use klein_wire::BackdropBlur;

pub fn has_wall(app: App) -> bool {
    app.settings.with(|settings| backdrop_active(&settings.backdrop))
}
/// On glass the quiet grey is one step stronger: what is behind it is not ours to choose.
pub fn muted(app: App) -> Color {
    if has_wall(app) { tokens().secondary } else { tokens().muted }
}
/// The soft band of it that a conversation stands on: out of focus, with some of the ground in it, and without an edge.
pub fn band(app: App) -> El {
    /// How far it reaches past the column.
    const REACH: f32 = 72.0;
    /// How far in from its sides it is all there.
    const FULL: f32 = REACH + size::COLUMN_GUTTER;
    let shade = || {
        let t = tokens();
        if t.dark { (0.16, 0.35) } else { (0.45, 0.88) }
    };
    let band = col().w(size::COLUMN + 2.0 * FULL).shrink(0.0);
    // The picture itself is out of focus where people chose that.
    band.child_if(memo(move || app.settings.with(|settings| settings.backdrop.blur != BackdropBlur::Full)), || {
        col().fill().material(Frost::blur(4.0).material(Color::CLEAR)).fade_edges(FULL, 0.0, FULL, 0.0)
    });
    let side = |left: bool| {
        col().w(FULL).shrink(0.0).bg(move || {
            let (ground, (half, full)) = (tokens().background, shade());
            let (from, to) = if left { (0.0, 1.0) } else { (1.0, 0.0) };
            Fill::linear((from, 0.0), (to, 0.0), &[(0.0, ground.a(0.0)), (0.5, klein_look::fade(ground, half)), (1.0, klein_look::fade(ground, full))])
        })
    };
    let middle = col().grow().bg(move || klein_look::fade(tokens().background, shade().1));
    band.child(row().fill().children([side(true), middle, side(false)]));
    let held = row().fill().clip().click_through().child(band);
    let wide = held.measured();
    effect(move || {
        let (own, room) = (size::COLUMN + 2.0 * FULL, wide.get().0);
        let w = own.min(room + 2.0 * REACH);
        band.w(w).offset(((room - w) / 2.0, 0.0));
    });
    held
}
/// How much of the ground is in the glass of the list. Dark text over a picture needs far more of it than light text does.
pub fn glass() -> Color {
    let t = tokens();
    if t.solid { t.background } else { klein_look::fade(t.background, if t.dark { 0.66 } else { 0.84 }) }
}
