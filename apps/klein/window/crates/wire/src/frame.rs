//! How messages lie on the connection: the header's length (u32, big-endian), the header as JSON, then the blobs it
//! lists, one after the other.

use crate::json::Bytes;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::borrow::Cow;
use std::io::{self, Read, Write};

/// The most one message may be, in bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub header: usize,
    pub blob: usize,
    /// How many blobs, and how much they may be together. The service refuses more as well, and hangs up.
    pub blobs: usize,
    pub all_blobs: usize,
}

impl Limits {
    fn allow(&self, blobs: impl Iterator<Item = u64> + Clone) -> bool {
        blobs.clone().count() <= self.blobs
            && blobs.clone().all(|length| length <= self.blob as u64)
            && blobs.sum::<u64>() <= self.all_blobs as u64
    }
}

impl Default for Limits {
    fn default() -> Self {
        Self {
            header: 64 << 20,
            blob: 256 << 20,
            blobs: 4096,
            all_blobs: 1 << 30,
        }
    }
}

#[derive(Debug)]
pub enum FrameError {
    TooLarge,
    /// Not a message. What follows cannot be found any more.
    Broken,
    Io(io::Error),
}

impl From<io::Error> for FrameError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

/// Any header, in either direction.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Header {
    pub t: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ch: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub args: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub value: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub payload: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub blobs: Vec<u64>,
}

/// Writes one message, or nothing of it when it is too large.
pub fn write_frame(
    to: &mut impl Write,
    mut header: Header,
    blobs: &[Bytes],
    limits: Limits,
) -> Result<(), FrameError> {
    if !limits.allow(blobs.iter().map(|blob| blob.len() as u64)) {
        return Err(FrameError::TooLarge);
    }
    header.blobs = blobs.iter().map(|blob| blob.len() as u64).collect();
    let text = serde_json::to_vec(&header).map_err(|_| FrameError::Broken)?;
    let length = u32::try_from(text.len())
        .ok()
        .filter(|_| text.len() <= limits.header)
        .ok_or(FrameError::TooLarge)?;
    to.write_all(&length.to_be_bytes())?;
    to.write_all(&text)?;
    for blob in blobs {
        to.write_all(blob)?;
    }
    to.flush()?;
    Ok(())
}

/// Reads one message, however the bytes are split. `None` when the other side closed between two.
pub fn read_frame(
    from: &mut impl Read,
    limits: Limits,
) -> Result<Option<(Header, Vec<Bytes>)>, FrameError> {
    let mut length = [0; 4];
    let mut have = 0;
    while have < length.len() {
        match from.read(&mut length[have..]) {
            Ok(0) if have == 0 => return Ok(None),
            Ok(0) => return Err(FrameError::Io(io::ErrorKind::UnexpectedEof.into())),
            Ok(more) => have += more,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error.into()),
        }
    }
    let length = u32::from_be_bytes(length) as usize;
    if length > limits.header {
        return Err(FrameError::TooLarge);
    }
    let header = parse(&read_bytes(from, length)?).ok_or(FrameError::Broken)?;
    if !limits.allow(header.blobs.iter().copied()) {
        return Err(FrameError::TooLarge);
    }
    let blobs = header
        .blobs
        .iter()
        .map(|length| read_bytes(from, *length as usize).map(Bytes::from));
    let blobs = blobs.collect::<Result<_, _>>()?;
    Ok(Some((header, blobs)))
}

/// Takes memory as the bytes come, not as much as the sender says there will be.
fn read_bytes(from: &mut impl Read, length: usize) -> Result<Vec<u8>, FrameError> {
    let mut bytes = Vec::with_capacity(length.min(1 << 20));
    from.by_ref().take(length as u64).read_to_end(&mut bytes)?;
    if bytes.len() < length {
        return Err(FrameError::Io(io::ErrorKind::UnexpectedEof.into()));
    }
    Ok(bytes)
}

fn parse(text: &[u8]) -> Option<Header> {
    let read = |text: &[u8]| {
        let mut json = serde_json::Deserializer::from_slice(text);
        json.disable_recursion_limit();
        let header = Header::deserialize(&mut json).ok()?;
        json.end().ok()?;
        Some(header)
    };
    read(text).or_else(|| match mend_halves(text) {
        Cow::Owned(mended) => read(&mended),
        Cow::Borrowed(_) => None,
    })
}

/// JavaScript strings can hold half an emoji (a text cut in the middle of one), which JSON.stringify writes as a lone
/// `\ud83d`. Rust has no such string: it becomes the replacement character, as it does on a page.
fn mend_halves(text: &[u8]) -> Cow<'_, [u8]> {
    let unit = |at: usize| -> Option<u16> {
        let escape = text.get(at..at + 6)?;
        let digits = escape
            .strip_prefix(b"\\u")
            .filter(|digits| digits.iter().all(u8::is_ascii_hexdigit))?;
        u16::from_str_radix(std::str::from_utf8(digits).ok()?, 16).ok()
    };
    let mut out: Option<Vec<u8>> = None;
    let mut at = 0;
    while at < text.len() {
        if text[at] != b'\\' {
            if let Some(out) = &mut out {
                out.push(text[at]);
            }
            at += 1;
            continue;
        }
        let first = unit(at);
        let high = first.is_some_and(|unit| (0xd800..0xdc00).contains(&unit));
        let paired = high && unit(at + 6).is_some_and(|unit| (0xdc00..0xe000).contains(&unit));
        let length = match first {
            None => 2,
            Some(_) if paired => 12,
            Some(_) => 6,
        };
        let end = (at + length).min(text.len());
        if first.is_some_and(|unit| (0xd800..0xe000).contains(&unit)) && !paired {
            out.get_or_insert_with(|| text[..at].to_vec())
                .extend_from_slice(b"\\ufffd");
        } else if let Some(out) = &mut out {
            out.extend_from_slice(&text[at..end]);
        }
        at = end;
    }
    out.map_or(Cow::Borrowed(text), Cow::Owned)
}
