//! The way to the service, whatever it runs over.

use crate::json::{Bytes, blob_index, decode, encode};
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError, Weak};
use std::time::Duration;

/// What the service gave: an answer or an event.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Payload {
    pub value: Value,
    /// The bytes `{"$blob": i}` stands for in `value`.
    pub blobs: Vec<Bytes>,
}

impl Payload {
    pub fn of<T: Serialize + ?Sized>(value: &T) -> Self {
        let mut blobs = Vec::new();
        Self {
            value: encode(value, &mut blobs),
            blobs,
        }
    }

    pub fn read<T: DeserializeOwned>(self) -> serde_json::Result<T> {
        decode(self.value, &self.blobs)
    }

    /// The bytes one of its values stands for.
    pub fn bytes(&self, value: &Value) -> Option<&Bytes> {
        self.blobs.get(blob_index(value)?)
    }
}

impl From<Value> for Payload {
    fn from(value: Value) -> Self {
        Self {
            value,
            blobs: Vec::new(),
        }
    }
}

/// The arguments of a call, by position.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Args {
    pub values: Vec<Value>,
    pub blobs: Vec<Bytes>,
}

impl From<Vec<Value>> for Args {
    fn from(values: Vec<Value>) -> Self {
        Self {
            values,
            blobs: Vec::new(),
        }
    }
}

impl Args {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with<T: Serialize>(mut self, value: T) -> Self {
        let value = encode(&value, &mut self.blobs);
        self.values.push(value);
        self
    }

    /// A last argument that may be left out.
    pub fn with_some<T: Serialize>(self, value: Option<T>) -> Self {
        match value {
            Some(value) => self.with(value),
            None => self,
        }
    }

    pub fn object(mut self, fill: impl FnOnce(Object) -> Object) -> Self {
        let object = fill(Object {
            fields: serde_json::Map::new(),
            blobs: self.blobs,
        });
        self.blobs = object.blobs;
        self.values.push(Value::Object(object.fields));
        self
    }

    /// One argument, as the service would read it.
    pub fn read<T: DeserializeOwned>(&self, index: usize) -> serde_json::Result<T> {
        decode(
            self.values.get(index).cloned().unwrap_or_default(),
            &self.blobs,
        )
    }
}

/// An argument that is written field by field.
pub struct Object {
    fields: serde_json::Map<String, Value>,
    blobs: Vec<Bytes>,
}

impl Object {
    pub fn put<T: Serialize>(mut self, name: &str, value: T) -> Self {
        let value = encode(&value, &mut self.blobs);
        self.fields.insert(name.to_owned(), value);
        self
    }

    /// Leaves the field out without a value, which is not the same as null.
    pub fn put_some<T: Serialize>(self, name: &str, value: Option<T>) -> Self {
        match value {
            Some(value) => self.put(name, value),
            None => self,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum WireError {
    /// The service's own words, for the user to read.
    Service(String),
    /// The connection is gone, or went before the answer came.
    Closed,
    /// More than a message may be.
    TooLarge,
    /// The answer is not what this channel answers with.
    Unreadable { channel: String },
}

impl fmt::Display for WireError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Service(message) => f.write_str(message),
            Self::Closed => f.write_str("Klein's background service stopped."),
            Self::TooLarge => f.write_str("That is too large to send."),
            Self::Unreadable { channel } => {
                write!(f, "Klein couldn't read the answer to {channel}.")
            }
        }
    }
}

impl std::error::Error for WireError {}

pub type Done = Box<dyn FnOnce(Result<Payload, WireError>) + Send>;
pub type Listener = Arc<dyn Fn(Payload) + Send + Sync>;

/// A connection to the service. `done` and listeners run on a thread of the connection, in the order the service sent
/// things; a call that cannot be sent may answer on the calling thread, before `call` returns.
pub trait Bridge: Send + Sync {
    fn call(&self, channel: &str, args: Args, done: Done);

    fn send(&self, channel: &str, args: Args);

    fn on(&self, channel: &str, listener: Listener) -> Subscription;

    /// Waits until everything sent so far is on its way, for the last words before the window quits.
    fn drain(&self, _timeout: Duration) -> bool {
        true
    }
}

/// Listens until it is dropped.
#[must_use = "a dropped subscription stops listening"]
#[derive(Default)]
pub struct Subscription(Option<Box<dyn FnOnce() + Send + Sync>>);

impl Subscription {
    pub fn new(stop: impl FnOnce() + Send + Sync + 'static) -> Self {
        Self(Some(Box::new(stop)))
    }

    /// Listens for as long as the connection is there.
    pub fn keep(mut self) {
        self.0 = None;
    }
}

impl fmt::Debug for Subscription {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Subscription")
    }
}

impl Drop for Subscription {
    fn drop(&mut self) {
        if let Some(stop) = self.0.take() {
            stop();
        }
    }
}

/// A lock whose holder panicked still has what it held.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Who listens to what.
#[derive(Default)]
pub(crate) struct Listeners(Mutex<Registry>);

#[derive(Default)]
struct Registry {
    next: u64,
    by_channel: HashMap<String, Vec<(u64, Listener)>>,
}

impl Listeners {
    pub fn add(self: &Arc<Self>, channel: &str, listener: Listener) -> Subscription {
        let mut registry = lock(&self.0);
        registry.next += 1;
        let id = registry.next;
        registry
            .by_channel
            .entry(channel.to_owned())
            .or_default()
            .push((id, listener));
        let (all, channel): (Weak<Self>, String) = (Arc::downgrade(self), channel.to_owned());
        Subscription::new(move || {
            let Some(all) = all.upgrade() else { return };
            // Dropped after the lock is released: what a listener holds may unsubscribe something itself.
            let mut gone = None;
            if let Some(listeners) = lock(&all.0).by_channel.get_mut(&channel)
                && let Some(at) = listeners.iter().position(|(other, _)| *other == id)
            {
                gone = Some(listeners.remove(at));
            }
            drop(gone);
        })
    }

    pub fn emit(&self, channel: &str, payload: Payload) {
        let mut listeners: Vec<Listener> = lock(&self.0)
            .by_channel
            .get(channel)
            .into_iter()
            .flatten()
            .map(|(_, listener)| listener.clone())
            .collect();
        // Most channels have one listener, which then gets the payload without a copy.
        let Some(last) = listeners.pop() else { return };
        for listener in listeners {
            listener(payload.clone());
        }
        last(payload);
    }
}
