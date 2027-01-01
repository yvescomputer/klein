//! What the window knows and does: signals over the model, actions over the wire. See README.md beside the crates.

mod app;
mod ask;
mod bodies;
mod boot;
mod calls;
mod censor;
mod censor_words;
mod chats;
mod checklists;
mod closing;
mod commands;
mod convert;
mod demo;
mod dictation;
mod documents;
mod events;
mod keep;
mod list;
mod panel;
mod projects;
mod providers;
mod queue;
mod remote;
mod remote_view;
mod restore;
mod saving;
mod sending;
mod sessions;
mod shown;
mod side;
mod stash;
mod stores;
mod surfaces;
mod tabs;
mod terminal;
mod threads;
mod words;

pub mod pets;
pub mod presets;

pub use app::{
    App, Confirm, Core, GitRead, KnownModels, LaunchNote, LaunchTone, ListView, MobileDialog,
    Nudge, Onboarding, PresetDialog, ProjectMenu, ReadPane, Rename, RemoteFile, RunSeed, SettingsNotice,
    SettingsSection, SettingsTarget, Signals, TabMenu, UndoNote, UsageRead,
};
pub use ask::{Answer, Ask};
pub use censor::censor;
pub use commands::PaletteAction;
pub use demo::DemoBridge;
pub use dictation::{DICTATION_RATE, DICTATION_SECONDS, Dictation, DictationPhase, Microphone, Recording};
pub use documents::{DocumentAsk, DocumentOpen};
pub use events::SUMMARY_MIN_CHARS;
pub use keep::Keep;
pub use panel::{Elsewhere, PanelPlace, PanelStatus, Panes, editor_name};
pub use remote_view::{RemoteView, remote_workspace_view};
pub use sending::SendHow;
pub use side::{Side, SidePhase};
pub use surfaces::{
    PdfPageSize, PdfPicture, PdfText, PdfTextItem, PdfTextStyle, SurfaceContext, SurfaceContextCan,
    SurfaceEvent, SurfaceFrame, SurfaceKind, SurfaceSize,
};
pub use tabs::TabSignals;
pub use terminal::{Shell, ShellEnd, ShellWrite, run_folder};

/// An id nothing else has, as `crypto.randomUUID` gives.
pub fn new_id() -> String {
    use std::hash::{BuildHasher, RandomState};
    // Each RandomState is seeded by the system.
    let high = RandomState::new().hash_one(0_u8);
    let low = RandomState::new().hash_one(1_u8);
    let bits = (u128::from(high) << 64) | u128::from(low);
    // The bits that say it is a random one.
    let bits = (bits & !(0xf << 76) & !(0x3 << 62)) | (0x4 << 76) | (0x2 << 62);
    let hex = format!("{bits:032x}");
    format!(
        "{}-{}-{}-{}-{}",
        &hex[..8],
        &hex[8..12],
        &hex[12..16],
        &hex[16..20],
        &hex[20..]
    )
}
