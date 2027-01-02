//! `saved-rows.ts`: which saved row each item of a loaded timeline is, so a save sends only what changed.

use klein_wire::{RowChange, RowChangeItem, RowChangeRowChange, RowChangeRowItem, TimelineChange};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock};

use crate::items::{Item, Timeline, TimelineItem};
use crate::shared::timeline_rows::steps_change;
use crate::timeline::restore_rows;
use crate::weak::WeakMap;

/// Where an item was loaded from: its place in the rows read with it.
#[derive(Debug, Clone)]
pub struct Place {
    rows: Arc<[f64]>,
    at: usize,
    saves: Option<f64>,
}

static PLACES: LazyLock<WeakMap<TimelineItem, Place>> = LazyLock::new(WeakMap::new);

/// `item` is what the window made of the row at `place`, the same row still.
pub(crate) fn keep_row(item: &Item, place: Place) {
    PLACES.set(item, place);
}

/// A timeline read from its rows: `restore_timeline`, with each item's row remembered for the next save.
pub fn load_timeline(saved: &[Value], rows: &[f64], saves: Option<f64>) -> Timeline {
    let rows: Arc<[f64]> = rows.into();
    let place = |at| Place {
        rows: Arc::clone(&rows),
        at,
        saves,
    };
    // An empty timeline can reopen with items seeded from its transcript.
    let known = rows.is_empty() || saved.len() == rows.len();
    let timeline = Timeline::new(restore_rows(saved, known.then_some(&place)));
    if rows.is_empty() {
        let _ = timeline.inner().place.set(place(0));
    }
    timeline
}

/// The saved timeline is known to have no rows, and these are the items the window made of it.
pub(crate) fn note_empty(timeline: &Timeline, saves: Option<f64>) {
    let rows: Arc<[f64]> = Arc::new([]);
    for (at, item) in timeline.iter().enumerate() {
        keep_row(
            item,
            Place {
                rows: Arc::clone(&rows),
                at,
                saves,
            },
        );
    }
    let _ = timeline.inner().place.set(Place { rows, at: 0, saves });
}

/// A chat's timeline as the database has it, as far as the window knows.
#[derive(Debug, Clone, Default)]
pub struct KnownRows {
    pub saves: Option<f64>,
    pub items: Timeline,
    /// The row of each item; `None` for one that isn't in a row yet.
    pub rows: Vec<Option<f64>>,
    /// This many items from the start are exactly the first rows.
    pub solid: usize,
    /// Whether that is all the rows there are, and all the items.
    pub complete: bool,
}

/// What is known of a timeline that was loaded and not saved since.
pub fn loaded_rows(items: &Timeline) -> KnownRows {
    let found: Vec<Option<Place>> = items.iter().map(|item| PLACES.get(item)).collect();
    let loaded = found.iter().flatten().next().or(items.inner().place.get());
    let Some(loaded) = loaded else {
        return KnownRows {
            saves: Some(0.0),
            items: items.clone(),
            rows: vec![None; items.len()],
            ..KnownRows::default()
        };
    };
    let row = |place: &Place| {
        Arc::ptr_eq(&place.rows, &loaded.rows)
            .then(|| place.rows.get(place.at).copied())
            .flatten()
    };
    let rows: Vec<Option<f64>> = found
        .iter()
        .map(|place| place.as_ref().and_then(row))
        .collect();
    let solid = (0..items.len())
        .take_while(|&at| {
            rows[at].is_some() && found[at].as_ref().is_some_and(|place| place.at == at)
        })
        .count();
    let complete = solid == items.len() && solid == loaded.rows.len();
    KnownRows {
        saves: loaded.saves,
        items: items.clone(),
        rows,
        solid,
        complete,
    }
}

/// Whether `items` were loaded again since `known`: their ids are new, so nothing in it names them.
pub fn loaded_since(known: &KnownRows, items: &[Item]) -> bool {
    let loaded = items.iter().find(|item| PLACES.get(item).is_some());
    loaded.is_some_and(|loaded| !known.items.iter().any(|item| item.id() == loaded.id()))
}

/// What takes the timeline from `known` to `items`, and how many items stay as they are before that. `None` when
/// nothing changed.
pub fn rows_change(known: &KnownRows, items: &[Item]) -> Option<(TimelineChange, usize)> {
    let most = known.solid.min(items.len());
    let start = (0..most)
        .take_while(|&at| Arc::ptr_eq(&known.items[at], &items[at]))
        .count();
    if known.complete && start == items.len() && start == known.items.len() {
        return None;
    }
    let mut at: HashMap<&str, (usize, f64)> = HashMap::new();
    for (index, item) in known.items.iter().enumerate().skip(start) {
        if let Some(row) = known.rows[index] {
            at.insert(item.id(), (index, row));
        }
    }
    let change = |item: &Item| -> RowChange {
        // Each row once, should two items share an id.
        let Some((was, row)) = at.remove(item.id()) else {
            return RowChangeItem {
                item: item.to_value(),
            }
            .into();
        };
        let before = &known.items[was];
        if Arc::ptr_eq(before, item) {
            return RowChange::Number(row);
        }
        match steps_change(before, item) {
            Some(change) => RowChangeRowChange { row, change }.into(),
            None => RowChangeRowItem {
                row,
                item: item.to_value(),
            }
            .into(),
        }
    };
    let rows = items[start..].iter().map(change).collect();
    let after = start.checked_sub(1).and_then(|last| known.rows[last]);
    Some((
        TimelineChange {
            saves: known.saves,
            take: None,
            after,
            rows,
        },
        start,
    ))
}
