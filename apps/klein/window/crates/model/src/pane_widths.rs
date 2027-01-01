//! `pane-widths.ts` and `pane-drag.ts`: widths of the panes either side of the chat, the chats sidebar on the left and
//! the side panel on the right, and how a drag or a key changes them.

use serde::Serialize;
use serde_json::Value;

use crate::js;

pub const SIDEBAR_DEFAULT: f64 = 248.0;
pub const SIDE_PANEL_DEFAULT: f64 = 460.0;
/// The side panel's default never takes more than this share of the window.
pub const SIDE_PANEL_DEFAULT_SHARE: f64 = 0.42;
/// The Document tab (PDFs) takes about half the window until its edge is dragged.
pub const DOCUMENT_PANEL_SHARE: f64 = 0.5;

/// The Document tab's width before it is dragged: half the window, never less than the panel's usual default.
/// `pane_layout` still keeps the chat its `CHAT_MIN`.
pub fn document_panel_default(window_width: f64) -> f64 {
    SIDE_PANEL_DEFAULT.max(js::round(window_width * DOCUMENT_PANEL_SHARE))
}

/// Bounds for the drag handles. The chat between the panes keeps `CHAT_MIN`, and the side panel's minimum plus
/// `CHAT_MIN` fit the 720px minimum window, where the chats list steps aside for the panel (the 1100px breakpoint).
pub const SIDEBAR_MIN: f64 = 200.0;
pub const SIDEBAR_MAX: f64 = 420.0;
pub const SIDE_PANEL_MIN: f64 = 300.0;
pub const CHAT_MIN: f64 = 420.0;

/// How far one arrow-key press moves a pane's edge, and with Shift held.
pub const KEY_STEP_PX: f64 = 16.0;
pub const KEY_STEP_LARGE_PX: f64 = 64.0;

/// How long a width that changed in one step is eased to.
pub const EASE_MS: f64 = 250.0;

pub fn clamp_width(value: f64, min: f64, max: f64) -> f64 {
    js::round(value.max(min).min(min.max(max)))
}

/// A width read back from the saved layout, kept within the bounds; anything that isn't a usable number (a hand-edited or
/// older workspace file) falls back to the pane's default.
pub fn restored_width(value: &Value, min: f64, max: f64) -> Option<f64> {
    value
        .as_f64()
        .filter(|value| value.is_finite())
        .map(|value| clamp_width(value, min, max))
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneBounds {
    /// The width as laid out now: dragged or default, within the window's room.
    pub width: f64,
    pub min: f64,
    pub max: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneRoom {
    pub window_width: f64,
    /// Dragged widths; `None` for the defaults.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sidebar_width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side_panel_width: Option<f64>,
    /// Whether the chats sidebar takes room beside the chat.
    pub sidebar_shown: bool,
    pub panel_open: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PaneLayout {
    pub sidebar: PaneBounds,
    pub panel: PaneBounds,
}

/// Both panes as they are laid out. The sidebar gives way first to the chat and the side panel's minimum, the side panel
/// then to the chat; on a window too small for even the minimums, the panes hold them and the chat gives.
pub fn pane_layout(room: &PaneRoom) -> PaneLayout {
    let window = room.window_width;
    let beside = if room.panel_open { SIDE_PANEL_MIN } else { 0.0 };
    let sidebar_max = SIDEBAR_MIN.max(SIDEBAR_MAX.min(window - CHAT_MIN - beside));
    let sidebar = room
        .sidebar_width
        .unwrap_or(SIDEBAR_DEFAULT)
        .min(sidebar_max);
    let panel_max =
        SIDE_PANEL_MIN.max(window - if room.sidebar_shown { sidebar } else { 0.0 } - CHAT_MIN);
    let default = SIDE_PANEL_DEFAULT.min(window * SIDE_PANEL_DEFAULT_SHARE);
    let panel = SIDE_PANEL_MIN.max(room.side_panel_width.unwrap_or(default).min(panel_max));
    PaneLayout {
        sidebar: PaneBounds {
            width: sidebar,
            min: SIDEBAR_MIN,
            max: sidebar_max,
        },
        panel: PaneBounds {
            width: panel,
            min: SIDE_PANEL_MIN,
            max: panel_max,
        },
    }
}

/// Which side of its pane a handle sits on: dragging away from the pane widens it.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum PaneEdge {
    Left,
    Right,
}

impl PaneEdge {
    fn sign(self) -> f64 {
        if self == Self::Right { 1.0 } else { -1.0 }
    }
}

/// The width a key press on a focused handle asks for, or `None` when the key isn't one of the handle's. Arrows move the
/// edge the way they point (Shift for bigger steps); Home and End give the pane its smallest and largest width.
pub fn keyed_width(key: &str, shift: bool, edge: PaneEdge, pane: &PaneBounds) -> Option<f64> {
    let direction = match key {
        "Home" => return Some(clamp_width(pane.min, pane.min, pane.max)),
        "End" => return Some(clamp_width(pane.max, pane.min, pane.max)),
        "ArrowRight" => 1.0,
        "ArrowLeft" => -1.0,
        _ => return None,
    };
    let step = if shift {
        KEY_STEP_LARGE_PX
    } else {
        KEY_STEP_PX
    };
    Some(clamp_width(
        pane.width + edge.sign() * direction * step,
        pane.min,
        pane.max,
    ))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ResizeCursor {
    Both,
    East,
    West,
}

impl ResizeCursor {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Both => "col-resize",
            Self::East => "e-resize",
            Self::West => "w-resize",
        }
    }
}

/// The pointer over a handle: both ways while the pane can grow and shrink, one way once it's at a limit, so the cursor
/// says which way is left. Not on Windows, which draws the one-way cursors as the same two-way arrow, so there the
/// split-bar cursor would only swap for a plainer one at a limit.
pub fn resize_cursor(edge: PaneEdge, pane: &PaneBounds, platform: &str) -> ResizeCursor {
    if platform == "win32" || pane.max <= pane.min {
        return ResizeCursor::Both;
    }
    let (grows, shrinks) = match edge {
        PaneEdge::Right => (ResizeCursor::East, ResizeCursor::West),
        PaneEdge::Left => (ResizeCursor::West, ResizeCursor::East),
    };
    if js::round(pane.width) <= pane.min {
        grows
    } else if js::round(pane.width) >= js::round(pane.max) {
        shrinks
    } else {
        ResizeCursor::Both
    }
}

/// One drag of a pane's edge. The pane takes the width `moved` gives; Escape gives up the drag, and the pane eases back to
/// `stored`, the width it had saved (`None` for the default). That can differ from the width it had on screen when the
/// window is too small for it, so a cancelled drag doesn't save the squeezed width.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PaneDrag {
    pub start_x: f64,
    pub edge: PaneEdge,
    /// The pane as it was laid out when the drag began.
    pub pane: PaneBounds,
    pub stored: Option<f64>,
}

impl PaneDrag {
    /// The width with the pointer at `x`.
    pub fn moved(&self, x: f64) -> f64 {
        clamp_width(
            self.pane.width + self.edge.sign() * (x - self.start_x),
            self.pane.min,
            self.pane.max,
        )
    }

    pub fn cursor(&self, width: f64, platform: &str) -> ResizeCursor {
        resize_cursor(self.edge, &PaneBounds { width, ..self.pane }, platform)
    }
}
