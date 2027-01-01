//! A chat's pet, small, in its row.

use hayai::*;
use klein_app::App;
use klein_app::pets::{CELL_HEIGHT, CELL_WIDTH, PetState, SHEET_COLUMNS, sheet_rows};
use klein_kit::ambient;
use klein_wire::PetInfo;

const HIGH: f32 = 20.0;

/// The pet doing what the chat does, over and over. Empty until its sheet is there.
pub fn list_pet(app: App, pet: &PetInfo, state: PetState) -> El {
    let wide = HIGH * CELL_WIDTH as f32 / CELL_HEIGHT as f32;
    let rows = sheet_rows(pet) as f32;
    let sheet = signal(None::<std::sync::Arc<[u8]>>);
    app.pet_sheet(pet).then(move |read| {
        if let Ok(Some(bytes)) = read {
            sheet.set(Some(bytes.to_vec().into()));
        }
    });
    let clock = ambient::clock(|| true);
    let frame = memo(move || if reduced_motion() { 0 } else { state.frame_at(clock.get() * 1000.0, true) });
    col().size(wide, HIGH).shrink(0.0).clip().semantics(|s| s.hidden = true).child_if(move || sheet.with(Option::is_some), move || {
        let e = image(sheet.peek().unwrap_or_default()).size(wide * SHEET_COLUMNS as f32, HIGH * rows);
        effect(move || _ = e.pin(Some(-wide * frame.get() as f32), Some(-HIGH * state.row() as f32), None, None));
        e
    })
}
