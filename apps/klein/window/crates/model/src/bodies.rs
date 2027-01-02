//! `bodies.ts`: the long texts cut from saved rows, read when a row is opened, and kept a while for one that is closed
//! and opened again.

use indexmap::{IndexMap, IndexSet};
use klein_wire::Body;
use std::sync::Arc;

use crate::items::{Item, Timeline, TimelineItem};
use crate::shared::timeline_rows::{Bodies, cut_ids, whole_deep};
use crate::weak::WeakMap;

/// Bodies read lately are kept for a row that is closed and opened again.
const MAX_KEPT: usize = 100;

#[derive(Debug, Clone, Default)]
pub struct KeptBodies {
    kept: IndexMap<u64, Arc<Body>>,
    /// Asked for and not sent yet; everything asked for at once goes in one request.
    asked: IndexSet<u64>,
    sent: IndexSet<u64>,
}

impl KeptBodies {
    /// The body of a cut row. One that isn't here is asked for.
    pub fn want(&mut self, id: u64) -> Option<Arc<Body>> {
        let found = self.kept.get(&id).cloned();
        if found.is_none() && !self.sent.contains(&id) {
            self.asked.insert(id);
        }
        found
    }

    /// The ids to ask the service for now.
    pub fn take_asked(&mut self) -> Vec<f64> {
        let asked = std::mem::take(&mut self.asked);
        self.sent.extend(asked.iter().copied());
        asked.into_iter().map(|id| id as f64).collect()
    }

    /// The answer to a request for `ids`. One that couldn't be read shows what its row still has: it is kept empty, or
    /// it would be asked for again.
    pub fn answered(&mut self, ids: &[f64], mut bodies: Bodies) {
        for id in ids.iter().map(|id| *id as u64) {
            self.sent.shift_remove(&id);
            self.kept.shift_remove(&id);
            self.kept
                .insert(id, Arc::new(bodies.remove(&id).unwrap_or_default()));
        }
        while self.kept.len() > MAX_KEPT {
            self.kept.shift_remove_index(0);
        }
    }
}

/// A chat's items with every long text in them, for find while it is open.
#[derive(Debug, Default)]
pub struct WholeItems {
    bodies: Bodies,
    /// The items made whole with these bodies, by the cut ones, so a row that didn't change stays the same one.
    made: WeakMap<TimelineItem, Item>,
}

impl WholeItems {
    /// The bodies to ask the service for before every long text is in.
    pub fn missing(&self, items: &[Item]) -> Vec<f64> {
        let ids = items.iter().flat_map(|item| cut_ids(item));
        ids.filter(|id| !self.bodies.contains_key(&(*id as u64)))
            .collect()
    }

    /// The answer to a request for `ids`. One that is gone is noted too, or it would be asked for again.
    pub fn answered(&mut self, ids: &[f64], mut bodies: Bodies) {
        for id in ids.iter().map(|id| *id as u64) {
            self.bodies
                .insert(id, bodies.remove(&id).unwrap_or_default());
        }
        self.made = WeakMap::new();
    }

    /// The items with the long texts there are.
    pub fn of(&self, items: &Timeline) -> Timeline {
        let whole = |item: &Item| {
            self.made.get(item).unwrap_or_else(|| {
                let full = whole_deep(item, &self.bodies);
                self.made.set(item, full.clone());
                full
            })
        };
        if self.bodies.is_empty() {
            return items.clone();
        }
        let whole: Vec<Item> = items.iter().map(whole).collect();
        let same = whole
            .iter()
            .zip(items.iter())
            .all(|(a, b)| Arc::ptr_eq(a, b));
        if same {
            items.clone()
        } else {
            Timeline::new(whole)
        }
    }
}
