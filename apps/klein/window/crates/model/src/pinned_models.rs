//! `pinned-models.ts`: the models kept at the top of the model menu.

use klein_wire::{PinnedModel, ProviderId};

pub fn is_pinned(pinned: &[PinnedModel], provider: &ProviderId, model: &str) -> bool {
    pinned
        .iter()
        .any(|entry| entry.provider == *provider && entry.model == model)
}

/// Without the model if it was pinned, else with it at the end.
pub fn toggle_pinned(
    pinned: &[PinnedModel],
    provider: &ProviderId,
    model: &str,
) -> Vec<PinnedModel> {
    let entry = PinnedModel {
        provider: provider.clone(),
        model: model.to_owned(),
    };
    let mut next: Vec<PinnedModel> = pinned
        .iter()
        .filter(|other| **other != entry)
        .cloned()
        .collect();
    if next.len() == pinned.len() {
        next.push(entry);
    }
    next
}
