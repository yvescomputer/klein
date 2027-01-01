//! `settings-patch.ts`: partial settings changes, as they are queued for the service's `settings:patch`: the nested
//! objects it deep-merges (backdrop, pet, computer) travel as just the fields that changed, so two edits to different
//! fields of one never undo each other.

use serde_json::{Map, Value};

/// The settings that change, by their names on the wire.
pub type SettingsPatch = Map<String, Value>;

/// The settings objects the service merges field by field.
const NESTED: [&str; 3] = ["backdrop", "pet", "computer"];

/// `base` with `patch` applied; nested objects merge their fields.
pub fn merge_settings_patch(base: &SettingsPatch, patch: &SettingsPatch) -> SettingsPatch {
    let mut next = base.clone();
    for (key, value) in patch {
        match (next.get_mut(key), value) {
            (Some(Value::Object(current)), Value::Object(incoming))
                if NESTED.contains(&key.as_str()) =>
            {
                current.extend(incoming.clone());
            }
            _ => {
                next.insert(key.clone(), value.clone());
            }
        }
    }
    next
}

/// Only the fields of `next` that differ from `previous`: what changing a nested object actually changed.
pub fn changed_fields(previous: &SettingsPatch, next: &SettingsPatch) -> SettingsPatch {
    let changed = next
        .iter()
        .filter(|(key, value)| previous.get(*key) != Some(*value));
    changed
        .map(|(key, value)| (key.clone(), value.clone()))
        .collect()
}

/// Just what `patch` changes in `base`: a whole nested object (Settings hands the pet or computer settings over entire)
/// shrinks to the fields that moved, and is dropped when none did.
pub fn patch_delta(base: &SettingsPatch, patch: &SettingsPatch) -> SettingsPatch {
    let mut delta = patch.clone();
    for key in NESTED {
        let Some(Value::Object(incoming)) = patch.get(key) else {
            continue;
        };
        let changed = match base.get(key) {
            Some(Value::Object(current)) => changed_fields(current, incoming),
            _ => incoming.clone(),
        };
        if changed.is_empty() {
            delta.shift_remove(key);
        } else {
            delta.insert(key.to_owned(), Value::Object(changed));
        }
    }
    delta
}

/// Settings changes waiting to be saved, and the save in flight. One save at a time: what was queued is claimed at once,
/// so a second flush while one is out never sends it again; it waits, then sends whatever came in meanwhile. A failed
/// save puts its changes back, under any newer ones.
#[derive(Debug, Clone, Default)]
pub struct SettingsFlusher {
    pending: SettingsPatch,
    carried: Option<SettingsPatch>,
    again: bool,
}

impl SettingsFlusher {
    /// Adds changes to send with the next flush.
    pub fn queue(&mut self, patch: &SettingsPatch) {
        self.pending = merge_settings_patch(&self.pending, patch);
    }

    /// What to send now, if anything. While a save is out it says nothing, and `saved` or `failed` goes on with it.
    pub fn flush(&mut self) -> Option<SettingsPatch> {
        if self.carried.is_some() {
            self.again = true;
            return None;
        }
        if self.pending.is_empty() {
            return None;
        }
        let sending = std::mem::take(&mut self.pending);
        self.carried = Some(sending.clone());
        Some(sending)
    }

    /// The save went through. Gives what to send next, when a flush was asked for meanwhile.
    pub fn saved(&mut self) -> Option<SettingsPatch> {
        self.carried = None;
        std::mem::take(&mut self.again)
            .then(|| self.flush())
            .flatten()
    }

    /// The save failed. Gives what to send next, when a flush was asked for meanwhile.
    pub fn failed(&mut self) -> Option<SettingsPatch> {
        if let Some(sent) = self.carried.take() {
            self.pending = merge_settings_patch(&sent, &self.pending);
        }
        std::mem::take(&mut self.again)
            .then(|| self.flush())
            .flatten()
    }

    /// Everything not saved yet, the save in flight included: what the service's settings don't show.
    pub fn unsaved(&self) -> SettingsPatch {
        match &self.carried {
            Some(carried) => merge_settings_patch(carried, &self.pending),
            None => self.pending.clone(),
        }
    }
}
