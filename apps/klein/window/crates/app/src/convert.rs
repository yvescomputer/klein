//! Between shapes that are the same on the wire.

use klein_wire::{ComposerContextItem, SavedDraftItem};
use serde::Serialize;
use serde::de::DeserializeOwned;

pub(crate) fn read_as<T: DeserializeOwned>(value: &impl Serialize) -> Option<T> {
    serde_json::from_value(serde_json::to_value(value).ok()?).ok()
}

pub(crate) fn context_of(kept: &[SavedDraftItem]) -> Vec<ComposerContextItem> {
    kept.iter().filter_map(read_as).collect()
}

pub(crate) fn saved_context(items: &[ComposerContextItem]) -> Vec<SavedDraftItem> {
    items.iter().filter_map(read_as).collect()
}
