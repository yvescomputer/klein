//! `side-chat-place.ts`: where the side chat sits over its chat: its right edge's distance from the pane's right edge,
//! and its top's from the pane's top. Measured from the right so it stays by the scrollbar, where it opens, as the
//! window resizes.

use serde::{Deserialize, Serialize};

use crate::js;

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SidePlace {
    pub right: f64,
    pub top: f64,
}

/// Room kept between the side chat and the pane's edges; on the right, past the scrollbar too.
pub const SIDE_MARGIN: f64 = 12.0;
const SCROLLBAR: f64 = 10.0;

pub const DEFAULT_PLACE: SidePlace = SidePlace {
    right: SCROLLBAR + SIDE_MARGIN,
    top: SIDE_MARGIN,
};

/// Where the place is stored, as JSON.
pub const PLACE_KEY: &str = "klein.side-chat.place";

/// Kept wholly inside the pane; a pane too small for it keeps its top-left corner in. Sizes are width and height.
pub fn clamp_place(place: SidePlace, side: (f64, f64), pane: (f64, f64)) -> SidePlace {
    let fit = |value: f64, max: f64| js::round(value.max(SIDE_MARGIN).min(SIDE_MARGIN.max(max)));
    SidePlace {
        right: fit(place.right, pane.0 - side.0 - SIDE_MARGIN),
        top: fit(place.top, pane.1 - side.1 - SIDE_MARGIN),
    }
}

/// Where the last side chat was left, so the next opens there; the default for anything unreadable.
pub fn load_place(stored: Option<&str>) -> SidePlace {
    stored
        .and_then(|stored| serde_json::from_str(stored).ok())
        .unwrap_or(DEFAULT_PLACE)
}

pub fn save_place(place: &SidePlace) -> String {
    crate::items::to_value(place).to_string()
}
