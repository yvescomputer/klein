//! Holds a surface against what Electron showed: it draws the demo workspace as `test/ui/studio/tour.cjs` walks it, at the
//! same size, scale and time of day, and lists what is missing, moved or looks different.
//!
//! ```text
//! klein-parity <ref-dir> [--theme dark|light|both] [--part chat] [--state navigation] [--region x,y,w,h] [--out dir]
//! ```
//!
//! A crate with only a part of the window can use it too, from an example of its own:
//!
//! ```no_run
//! fn main() -> std::process::ExitCode {
//!     klein_parity::main(|stage| {
//!         let demo = stage.demo();
//!         hayai::text(demo.home_dir)
//!     })
//! }
//! ```

mod cli;
mod compare;
mod dom;
mod drawn;
mod pixels;
mod reference;
mod seen;
mod tour;

pub use cli::{Args, hold, main, run_one, run_ready, without_a_window};
pub use drawn::shot;
pub use compare::{Finding, Report, compare};
pub use reference::{Clock, Reference};
pub use seen::{Css, Item, Kind, Shot};
pub use tour::{Stage, parts, states, walk};
