//! What crosses between Klein's service and its window, and the connection itself.
//!
//! [`types`] and [`calls`] are written by `gen/wire.mjs` from `src/shared` and `src/preload.ts`; the rest is by hand.
//! Nothing here knows Hayai: callbacks run on the connection's own threads, and whoever asks moves them to its own.

#[macro_use]
mod json;
pub mod bridge;
pub mod calls;
pub mod fake;
pub mod frame;
pub mod klein;
#[cfg(any(unix, windows))]
pub mod socket;
pub mod types;

pub use bridge::{Args, Bridge, Payload, Subscription, WireError};
pub use fake::FakeBridge;
pub use json::{ById, Bytes, Map, unknown_shapes_read};
pub use klein::{
    FlushRequest, Klein, Reply, SnapshotRequest, WindowCommand, WindowOptions, WindowState,
};
#[cfg(any(unix, windows))]
pub use socket::SocketBridge;
pub use types::*;
