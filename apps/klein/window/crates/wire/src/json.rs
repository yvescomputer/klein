//! How TypeScript's types read and write as JSON: words, unions, null beside absent, and bytes sent beside the text.

use indexmap::IndexMap;
use serde::de::{DeserializeOwned, Error as _};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use std::cell::{Cell, RefCell};
use std::ops::Deref;
use std::sync::Arc;

/// A `Record<string, T>`, in the order it was written.
pub type Map<T> = IndexMap<String, T>;

thread_local! {
    /// The bytes that go with the JSON being read or written on this thread.
    static BLOBS: RefCell<Option<Vec<Bytes>>> = const { RefCell::new(None) };
    static UNKNOWN: Cell<usize> = const { Cell::new(0) };
}

/// How many words and shapes this thread has read that the types don't have. They are kept as they came, so this
/// only tells that the service knows something the window does not.
pub fn unknown_shapes_read() -> usize {
    UNKNOWN.get()
}

pub(crate) fn saw_unknown() {
    UNKNOWN.set(UNKNOWN.get() + 1);
}

/// Puts `blobs` beside the JSON that `work` reads or writes, and gives back what is there afterwards.
fn beside<T>(blobs: Vec<Bytes>, work: impl FnOnce() -> T) -> (T, Vec<Bytes>) {
    struct Restore(Option<Vec<Bytes>>);
    impl Drop for Restore {
        fn drop(&mut self) {
            BLOBS.set(self.0.take());
        }
    }
    let restore = Restore(BLOBS.replace(Some(blobs)));
    let out = work();
    let blobs = BLOBS.take().unwrap_or_default();
    drop(restore);
    (out, blobs)
}

/// `value` as JSON, its bytes added to `blobs`.
pub(crate) fn encode<T: Serialize + ?Sized>(value: &T, blobs: &mut Vec<Bytes>) -> Value {
    let (made, all) = beside(std::mem::take(blobs), || serde_json::to_value(value));
    *blobs = all;
    let mut made = made.expect("what Klein sends always has a JSON form");
    whole_numbers(&mut made);
    made
}

pub(crate) fn decode<T: DeserializeOwned>(value: Value, blobs: &[Bytes]) -> serde_json::Result<T> {
    beside(blobs.to_vec(), || T::deserialize(value)).0
}

/// Writes 5.0 as 5, as JavaScript does.
fn whole_numbers(value: &mut Value) {
    const SAFE: f64 = 9_007_199_254_740_991.0;
    match value {
        Value::Number(number) => {
            if let Some(float) = number
                .as_f64()
                .filter(|float| number.is_f64() && float.fract() == 0.0 && float.abs() <= SAFE)
            {
                *number = (float as i64).into();
            }
        }
        Value::Array(entries) => entries.iter_mut().for_each(whole_numbers),
        Value::Object(entries) => entries.values_mut().for_each(whole_numbers),
        _ => {}
    }
}

/// A `Uint8Array` or `ArrayBuffer`. It travels beside the message, and `{"$blob": i}` stands in its place.
#[derive(Clone, Default, PartialEq, Eq, Hash)]
pub struct Bytes(Arc<Vec<u8>>);

impl std::fmt::Debug for Bytes {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Bytes({})", self.len())
    }
}

impl Deref for Bytes {
    type Target = [u8];
    fn deref(&self) -> &[u8] {
        &self.0
    }
}

impl From<Vec<u8>> for Bytes {
    fn from(bytes: Vec<u8>) -> Self {
        Self(Arc::new(bytes))
    }
}

impl From<&[u8]> for Bytes {
    fn from(bytes: &[u8]) -> Self {
        bytes.to_vec().into()
    }
}

/// Which blob a `{"$blob": i}` stands for.
pub(crate) fn blob_index(value: &Value) -> Option<usize> {
    let object = value.as_object().filter(|object| object.len() == 1)?;
    usize::try_from(object.get("$blob")?.as_u64()?).ok()
}

impl Serialize for Bytes {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let index = BLOBS.with_borrow_mut(|blobs| {
            let blobs = blobs.as_mut()?;
            blobs.push(self.clone());
            Some(blobs.len() - 1)
        });
        let index =
            index.ok_or_else(|| serde::ser::Error::custom("bytes only go beside a message"))?;
        serializer.collect_map([("$blob", index)])
    }
}

impl<'de> Deserialize<'de> for Bytes {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = Value::deserialize(deserializer)?;
        let index = blob_index(&value).ok_or_else(|| D::Error::custom("expected bytes"))?;
        BLOBS
            .with_borrow(|blobs| blobs.as_ref()?.get(index).cloned())
            .ok_or_else(|| D::Error::custom("bytes that did not come with the message"))
    }
}

/// A `Map<number, T>`, as its entries: JSON has no keys that are numbers.
#[derive(Debug, Clone, PartialEq)]
pub struct ById<T>(pub IndexMap<i64, T>);

impl<T> Default for ById<T> {
    fn default() -> Self {
        Self(IndexMap::new())
    }
}

impl<T: Serialize> Serialize for ById<T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.collect_seq(self.0.iter())
    }
}

impl<'de, T: DeserializeOwned> Deserialize<'de> for ById<T> {
    /// Also an object, which is what a service gets from `Object.fromEntries`.
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let entries: IndexMap<i64, T> = match Value::deserialize(deserializer)? {
            value @ Value::Array(_) => {
                let pairs: Vec<(i64, T)> =
                    serde_json::from_value(value).map_err(D::Error::custom)?;
                pairs.into_iter().collect()
            }
            value => {
                let pairs: Map<T> = serde_json::from_value(value).map_err(D::Error::custom)?;
                let pairs = pairs
                    .into_iter()
                    .map(|(id, entry)| Ok((id.parse().map_err(D::Error::custom)?, entry)));
                pairs.collect::<Result<_, D::Error>>()?
            }
        };
        Ok(Self(entries))
    }
}

/// For `x?: T | null`: `None` is left out, `Some(None)` is null.
pub(crate) mod maybe_null {
    use serde::{Deserialize, Deserializer, Serialize, Serializer};

    pub fn serialize<T: Serialize, S: Serializer>(
        value: &Option<Option<T>>,
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        value
            .as_ref()
            .and_then(Option::as_ref)
            .serialize(serializer)
    }

    pub fn deserialize<'de, T: Deserialize<'de>, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Option<Option<T>>, D::Error> {
        Option::<T>::deserialize(deserializer).map(Some)
    }
}

/// For `x?: unknown`: null is a value like any other.
pub(crate) fn even_null<'de, D: Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Value>, D::Error> {
    Value::deserialize(deserializer).map(Some)
}

/// Whether a value has the shape of a type, and how many of its fields the type doesn't know. A union reads as the
/// shape that knows the most of it.
pub(crate) trait Fits {
    fn fits(value: &Value) -> Option<usize>;
}

impl Fits for String {
    fn fits(value: &Value) -> Option<usize> {
        value.is_string().then_some(0)
    }
}

impl Fits for f64 {
    fn fits(value: &Value) -> Option<usize> {
        value.is_number().then_some(0)
    }
}

/// A struct as its fields tell it: literals that must match, and names it needs and knows. Something its literals
/// already tell apart may lack a field, as an old chat's can, but any shape that lacks fewer comes before it.
pub(crate) fn object_fits(
    value: &Value,
    tags: &[(&str, &[&str])],
    needs: &[&str],
    knows: &[&str],
) -> Option<usize> {
    let object = value.as_object()?;
    let tagged = tags.iter().all(|(name, words)| match object.get(*name) {
        Some(Value::String(word)) => words.contains(&word.as_str()),
        _ => false,
    });
    let lacks = needs
        .iter()
        .filter(|name| !object.contains_key(**name))
        .count();
    if !tagged || (lacks > 0 && tags.is_empty()) {
        return None;
    }
    let strange = object
        .keys()
        .filter(|key| !knows.contains(&key.as_str()))
        .count();
    Some(lacks * 1_000 + strange)
}

macro_rules! fits {
    ($name:ident, tags: [$($tag:expr),*], needs: [$($need:literal),*], knows: [$($know:literal),*]) => {
        impl crate::json::Fits for $name {
            fn fits(value: &serde_json::Value) -> Option<usize> {
                crate::json::object_fits(value, &[$($tag),*], &[$($need),*], &[$($know),*])
            }
        }
    };
}

/// A union of strings. A word it doesn't have is kept in `Unknown`.
macro_rules! words {
    ($(#[$meta:meta])* $name:ident { $($variant:ident = $word:literal,)+ }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq, Eq, Hash, PartialOrd, Ord)]
        pub enum $name {
            $($variant,)+
            /// A word from a service newer than this window.
            Unknown(String),
        }

        impl $name {
            pub const ALL: &'static [Self] = &[$(Self::$variant),+];

            pub fn as_str(&self) -> &str {
                match self {
                    $(Self::$variant => $word,)+
                    Self::Unknown(word) => word,
                }
            }
        }

        impl From<&str> for $name {
            fn from(word: &str) -> Self {
                match word {
                    $($word => Self::$variant,)+
                    _ => Self::Unknown(word.to_owned()),
                }
            }
        }

        /// The only word there is, or none yet.
        impl Default for $name {
            fn default() -> Self {
                match Self::ALL {
                    [only] => only.clone(),
                    _ => Self::Unknown(String::new()),
                }
            }
        }

        impl std::fmt::Display for $name {
            fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                serializer.serialize_str(self.as_str())
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                let word = Self::from(std::borrow::Cow::<str>::deserialize(deserializer)?.as_ref());
                if matches!(word, Self::Unknown(_)) {
                    crate::json::saw_unknown();
                }
                Ok(word)
            }
        }
    };
}

/// A union of shapes. One it doesn't have is kept as it came in `Unknown`.
macro_rules! one_of {
    ($(#[$meta:meta])* $name:ident { $($variant:ident($shape:ty),)+ }) => {
        $(#[$meta])*
        #[derive(Debug, Clone, PartialEq)]
        pub enum $name {
            $($variant($shape),)+
            /// A shape from a service newer than this window.
            Unknown(serde_json::Value),
        }

        impl Default for $name {
            fn default() -> Self {
                Self::Unknown(serde_json::Value::Null)
            }
        }

        $(impl From<$shape> for $name {
            fn from(shape: $shape) -> Self {
                Self::$variant(shape)
            }
        })+

        impl crate::json::Fits for $name {
            fn fits(value: &serde_json::Value) -> Option<usize> {
                [$(<$shape as crate::json::Fits>::fits(value)),+].into_iter().flatten().min()
            }
        }

        impl serde::Serialize for $name {
            fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                match self {
                    $(Self::$variant(shape) => shape.serialize(serializer),)+
                    Self::Unknown(value) => value.serialize(serializer),
                }
            }
        }

        impl<'de> serde::Deserialize<'de> for $name {
            fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
                type Read = fn(&serde_json::Value) -> Option<$name>;
                let value = serde_json::Value::deserialize(deserializer)?;
                let mut best: Option<(usize, Read)> = None;
                $(if let Some(extra) = <$shape as crate::json::Fits>::fits(&value)
                    && best.is_none_or(|(least, _)| extra < least)
                {
                    best = Some((extra, |value| <$shape>::deserialize(value).ok().map(Self::$variant)));
                })+
                Ok(best.and_then(|(_, read)| read(&value)).unwrap_or_else(|| {
                    crate::json::saw_unknown();
                    Self::Unknown(value)
                }))
            }
        }
    };
}
