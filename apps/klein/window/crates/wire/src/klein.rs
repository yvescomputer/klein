//! The service as `window.klein` was to the page. Most of its methods are in [`crate::calls`].

use crate::bridge::{Args, Bridge, Payload, Subscription, WireError, lock};
use crate::json::Bytes;
use crate::types::Tab;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::future::Future;
use std::pin::Pin;
use std::sync::{Arc, Condvar, Mutex, PoisonError};
use std::task::{Context, Poll, Waker};
use std::time::Duration;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Does {
    Call,
    Send,
    Event,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Method {
    /// Its name in KleinApi, `sites.list` for one in a group.
    pub name: &'static str,
    pub does: Does,
    pub channel: &'static str,
}

/// Cheap to clone; every clone talks over the same connection.
#[derive(Clone)]
pub struct Klein {
    bridge: Arc<dyn Bridge>,
}

impl Klein {
    pub fn new(bridge: impl Bridge + 'static) -> Self {
        Self {
            bridge: Arc::new(bridge),
        }
    }

    pub fn over(bridge: Arc<dyn Bridge>) -> Self {
        Self { bridge }
    }

    pub fn bridge(&self) -> &Arc<dyn Bridge> {
        &self.bridge
    }

    /// Calls a channel by name.
    pub fn ask<T: DeserializeOwned + Send + 'static>(&self, channel: &str, args: Args) -> Reply<T> {
        let name = channel.to_owned();
        self.start(channel, args, move |payload| {
            payload
                .read()
                .map_err(|_| WireError::Unreadable { channel: name })
        })
    }

    /// Calls a channel whose answer says nothing but that it is done.
    pub fn ask_done(&self, channel: &str, args: Args) -> Reply<()> {
        self.start(channel, args, |_| Ok(()))
    }

    fn start<T: Send + 'static>(
        &self,
        channel: &str,
        args: Args,
        read: impl FnOnce(Payload) -> Result<T, WireError> + Send + 'static,
    ) -> Reply<T> {
        let slot = Arc::new(Slot::default());
        let settle = Settle(Some(slot.clone()));
        self.bridge.call(
            channel,
            args,
            Box::new(move |answer| settle.with(answer.and_then(read))),
        );
        Reply(slot)
    }

    /// Sends to a channel that doesn't answer.
    pub fn tell(&self, channel: &str, args: Args) {
        self.bridge.send(channel, args);
    }

    /// Listens to a channel by name. An event that cannot be read is passed over, and named on stderr without what it
    /// said: it may hold the user's text.
    pub fn listen<T: DeserializeOwned>(
        &self,
        channel: &str,
        listener: impl Fn(T) + Send + Sync + 'static,
    ) -> Subscription {
        let name = channel.to_owned();
        self.bridge.on(
            channel,
            Arc::new(move |payload| match payload.read() {
                Ok(event) => listener(event),
                Err(_) => eprintln!("Klein couldn't read an event on {name}."),
            }),
        )
    }

    /// See [`Bridge::drain`].
    pub fn drain(&self, timeout: Duration) -> bool {
        self.bridge.drain(timeout)
    }

    /// Turns a recording into text: one channel at 16 kHz. The samples go as the little-endian bytes of a Float32Array.
    pub fn transcribe(&self, samples: &[f32]) -> Reply<String> {
        let bytes: Vec<u8> = samples
            .iter()
            .flat_map(|sample| sample.to_le_bytes())
            .collect();
        self.ask("dictation:transcribe", Args::new().with(Bytes::from(bytes)))
    }

    /// The service asks for the open tabs, to hand them to the next window.
    pub fn on_snapshot(
        &self,
        listener: impl Fn(SnapshotRequest) + Send + Sync + 'static,
    ) -> Subscription {
        let klein = self.clone();
        self.listen("klein:snapshot", move |id: String| {
            listener(SnapshotRequest {
                klein: klein.clone(),
                id: Some(id),
            });
        })
    }

    /// The service is about to quit, and waits until everything unsaved is with it.
    pub fn on_flush(
        &self,
        listener: impl Fn(FlushRequest) + Send + Sync + 'static,
    ) -> Subscription {
        let klein = self.clone();
        self.listen("klein:flush", move |_: Value| {
            listener(FlushRequest(klein.clone()))
        })
    }
}

/// The window's own channels, which a page had Electron for (src/main/native-window.ts).
impl Klein {
    /// How to open.
    pub fn window_options(&self) -> Reply<WindowOptions> {
        self.ask("window:options", Args::new())
    }

    /// Where the window is now, in logical pixels. The service saves it, and tells whether the window has the focus.
    pub fn window_state(&self, state: &WindowState) {
        self.tell("window:state", Args::new().with(state));
    }

    /// The close button. The service decides what it means, and ends the connection when the window is to go.
    pub fn window_close(&self) {
        self.tell("window:close", Args::new());
    }

    pub fn on_window_command(
        &self,
        listener: impl Fn(WindowCommand) + Send + Sync + 'static,
    ) -> Subscription {
        self.listen("klein:window-command", listener)
    }
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowOptions {
    pub width: f64,
    pub height: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    pub min_width: f64,
    pub min_height: f64,
    pub maximized: bool,
    /// Shown until the first frame, as #rrggbb.
    pub background: String,
    pub dark: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct WindowState {
    /// On Wayland a window has no position.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
    pub minimized: bool,
    pub focused: bool,
    pub visible: bool,
    pub scale: f64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "command", rename_all = "camelCase")]
pub enum WindowCommand {
    Show,
    Focus,
    Maximize,
    Restore,
    Appearance {
        background: String,
        dark: bool,
    },
    #[serde(other)]
    Unknown,
}

/// Has to be answered; dropped, it answers that there is nothing.
pub struct SnapshotRequest {
    klein: Klein,
    id: Option<String>,
}

impl SnapshotRequest {
    pub fn answer(self, tabs: &[Tab]) {
        self.answer_json(crate::bridge::Payload::of(tabs).value);
    }

    /// For tabs that are kept in another form than [`Tab`].
    pub fn answer_json(mut self, tabs: Value) {
        if let Some(id) = self.id.take() {
            self.klein
                .tell("app:snapshot", Args::new().with(&id).with(&tabs));
        }
    }
}

impl Drop for SnapshotRequest {
    fn drop(&mut self) {
        if let Some(id) = self.id.take() {
            self.klein
                .tell("app:snapshot", Args::new().with(&id).with(&Value::Null));
        }
    }
}

/// Keep it until everything is saved: dropping it says so.
pub struct FlushRequest(Klein);

impl FlushRequest {
    pub fn done(self) {}
}

impl Drop for FlushRequest {
    fn drop(&mut self) {
        self.0.tell("app:flushed", Args::new());
    }
}

type Answer<T> = Result<T, WireError>;

enum State<T> {
    Waiting(Option<Waker>),
    Then(Box<dyn FnOnce(Answer<T>) + Send>),
    Here(Answer<T>),
    Taken,
}

struct Slot<T> {
    state: Mutex<State<T>>,
    here: Condvar,
}

impl<T> Default for Slot<T> {
    fn default() -> Self {
        Self {
            state: Mutex::new(State::Waiting(None)),
            here: Condvar::new(),
        }
    }
}

/// Settles a reply once; dropped without an answer, the connection is gone.
struct Settle<T>(Option<Arc<Slot<T>>>);

impl<T> Settle<T> {
    fn with(mut self, answer: Answer<T>) {
        self.put(answer);
    }

    fn put(&mut self, answer: Answer<T>) {
        let Some(slot) = self.0.take() else { return };
        let mut state = lock(&slot.state);
        match std::mem::replace(&mut *state, State::Taken) {
            State::Then(then) => {
                drop(state);
                then(answer);
            }
            State::Waiting(waker) => {
                *state = State::Here(answer);
                drop(state);
                slot.here.notify_all();
                if let Some(waker) = waker {
                    waker.wake();
                }
            }
            State::Here(_) | State::Taken => {}
        }
    }
}

impl<T> Drop for Settle<T> {
    fn drop(&mut self) {
        self.put(Err(WireError::Closed));
    }
}

/// An answer on its way. The call is already sent: dropping this only means nobody reads the answer.
pub struct Reply<T>(Arc<Slot<T>>);

impl<T> Reply<T> {
    /// Runs on the connection's thread, or right here when the answer already came.
    pub fn then(self, then: impl FnOnce(Result<T, WireError>) + Send + 'static) {
        let mut state = lock(&self.0.state);
        match std::mem::replace(&mut *state, State::Taken) {
            State::Here(answer) => {
                drop(state);
                then(answer);
            }
            _ => *state = State::Then(Box::new(then)),
        }
    }

    /// Blocks until the answer comes. Never on the connection's own thread, which is the one that brings it.
    pub fn wait(self) -> Result<T, WireError> {
        let mut state = lock(&self.0.state);
        loop {
            match std::mem::replace(&mut *state, State::Waiting(None)) {
                State::Here(answer) => return answer,
                State::Taken => return Err(WireError::Closed),
                other => *state = other,
            }
            state = self
                .0
                .here
                .wait(state)
                .unwrap_or_else(PoisonError::into_inner);
        }
    }
}

impl<T> Future for Reply<T> {
    type Output = Result<T, WireError>;

    fn poll(self: Pin<&mut Self>, context: &mut Context<'_>) -> Poll<Self::Output> {
        let mut state = lock(&self.0.state);
        match std::mem::replace(&mut *state, State::Taken) {
            State::Here(answer) => Poll::Ready(answer),
            _ => {
                *state = State::Waiting(Some(context.waker().clone()));
                Poll::Pending
            }
        }
    }
}
