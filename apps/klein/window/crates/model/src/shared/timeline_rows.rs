//! `shared/timeline-rows.ts` and `shared/timeline.ts`: a chat's timeline as it is stored and sent, one row per item.
//! What a folded row doesn't show (long tool output and input, diffs) is cut from the row and kept beside it, to be read
//! when the row opens. Cutting is the service's; the window only makes items whole again.

use klein_wire::{
    Body, StepsChange, StepsChangeStep, StepsChangeStepAtChange, StepsChangeStepItem,
    TimelineItemNoticeLevel,
};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;

use crate::items::{self, Item, SubagentItem, Timeline, TimelineItem, to_value};
use crate::js;

/// A cut text keeps this much of its start, in UTF-16 units.
pub const CUT_LENGTH: usize = 200;
/// A row uses these whole: to name files, open them and load their images.
const WHOLE_KEYS: &[&str] = &[
    "path",
    "file_path",
    "filePath",
    "notebook_path",
    "oldPath",
    "cwd",
    "url",
];
const MAX_PATH: usize = 4_096;

pub fn clip_text(text: &str) -> &str {
    js::head(text, CUT_LENGTH)
}

/// A value with every long text in it clipped.
fn clip(value: &Value) -> Value {
    match value {
        Value::String(text) => clip_text(text).into(),
        Value::Array(entries) => entries.iter().map(clip).collect(),
        Value::Object(entries) => {
            let entry = |(key, entry): (&String, &Value)| {
                let path = entry
                    .as_str()
                    .is_some_and(|path| js::length(path) < MAX_PATH);
                let kept = path && WHOLE_KEYS.contains(&key.as_str());
                (key.clone(), if kept { entry.clone() } else { clip(entry) })
            };
            Value::Object(entries.iter().map(entry).collect())
        }
        _ => value.clone(),
    }
}

/// A cut item with its body back in place. A field that changed after it was cut wins over the body's, and text added to
/// the end of one follows it.
pub fn whole(light: &TimelineItem, body: &Body) -> TimelineItem {
    let mut item = light.to_value();
    let Some(fields) = item.as_object_mut() else {
        return light.clone();
    };
    fields.remove("cut");
    for (field, full) in body {
        let clipped = clip(full);
        let now = fields.get(field).cloned().unwrap_or(Value::Null);
        if js::same_value(&now, &clipped) {
            fields.insert(field.clone(), full.clone());
            continue;
        }
        match (now, &clipped, full) {
            // A completed edit adds changes to the input it started with.
            (Value::Object(mut now), Value::Object(clipped), Value::Object(full))
                if field == "input" =>
            {
                for (key, value) in &mut now {
                    if let (Some(full), Some(clipped)) = (full.get(key), clipped.get(key))
                        && js::same_value(value, clipped)
                    {
                        *value = full.clone();
                    }
                }
                fields.insert(field.clone(), Value::Object(now));
            }
            (Value::String(now), Value::String(clipped), Value::String(full)) => {
                if let Some(added) = now.strip_prefix(clipped.as_str()) {
                    fields.insert(field.clone(), format!("{full}{added}").into());
                }
            }
            _ => {}
        }
    }
    TimelineItem::read(&item).unwrap_or_else(|| light.clone())
}

fn cut_of(item: &TimelineItem) -> Option<f64> {
    match item {
        TimelineItem::Tool(tool) => tool.cut.as_ref().map(|cut| cut.id),
        TimelineItem::Changes(card) => card.cut.as_ref().map(|cut| cut.id),
        _ => None,
    }
}

/// The bodies an item was cut to, its steps' included.
pub fn cut_ids(item: &TimelineItem) -> Vec<f64> {
    match item {
        TimelineItem::Subagent(card) => card.items.iter().flat_map(|step| cut_ids(step)).collect(),
        _ => cut_of(item).into_iter().collect(),
    }
}

/// The body a number names. Ids are whole numbers; they cross the wire as JavaScript numbers.
pub type Bodies = HashMap<u64, Body>;

/// Every cut item in `item` made whole again; the very same item when nothing in it was cut, and a body that is gone
/// leaves its item as it is.
pub fn whole_deep(item: &Item, bodies: &Bodies) -> Item {
    if let TimelineItem::Subagent(card) = &**item {
        let steps: Vec<Item> = card
            .items
            .iter()
            .map(|step| whole_deep(step, bodies))
            .collect();
        if steps
            .iter()
            .zip(card.items.iter())
            .all(|(a, b)| Arc::ptr_eq(a, b))
        {
            return item.clone();
        }
        return items::item(SubagentItem {
            items: Timeline::new(steps),
            ..card.clone()
        });
    }
    match cut_of(item).and_then(|id| bodies.get(&(id as u64))) {
        Some(body) => Arc::new(whole(item, body)),
        None => item.clone(),
    }
}

// ---- changes ----------------------------------------------------------------------

/// How `after` differs from the subagent saved as `before`; `None` when either isn't one.
pub fn steps_change(before: &TimelineItem, after: &TimelineItem) -> Option<StepsChange> {
    let (before, after) = (before.subagent()?, after.subagent()?);
    let places: HashMap<&str, usize> = before
        .items
        .iter()
        .enumerate()
        .map(|(at, step)| (step.id(), at))
        .collect();
    let mut card = match to_value(&SubagentItem {
        items: Timeline::default(),
        ..after.clone()
    }) {
        Value::Object(card) => card,
        _ => return None,
    };
    card.remove("items");
    let steps = after.items.iter().map(|step| -> StepsChangeStep {
        let Some(&at) = places.get(step.id()) else {
            return StepsChangeStepItem {
                item: step.to_value(),
            }
            .into();
        };
        let was = &before.items[at];
        if Arc::ptr_eq(was, step) {
            return StepsChangeStep::Number(at as f64);
        }
        match steps_change(was, step) {
            Some(change) => StepsChangeStepAtChange {
                at: at as f64,
                change,
            }
            .into(),
            None => StepsChangeStepItem {
                item: step.to_value(),
            }
            .into(),
        }
    });
    Some(StepsChange {
        steps: steps.collect(),
        card: card.into_iter().collect(),
    })
}

/// The saved rows aren't the ones a change was made against: the whole timeline has to be sent. Errors cross to the
/// window as text.
pub const STALE_TIMELINE: &str = "The saved timeline changed.";

/// Full activity is kept for this many recent rows. Older chat messages survive indefinitely.
pub const MAX_ITEMS: usize = 2_000;

/// An interrupted turn may have thousands of tool calls and no final reply in the transcript. Keep the conversation even
/// when only part of a turn fits, including the original prompt that owns any steered follow-ups.
pub fn compact_timeline(items: &Timeline) -> Timeline {
    let Some(start) = items
        .len()
        .checked_sub(MAX_ITEMS)
        .filter(|start| *start > 0)
    else {
        return items.clone();
    };
    let told = |item: &TimelineItem| match item {
        TimelineItem::User(_) | TimelineItem::Steer(_) | TimelineItem::Assistant(_) => true,
        TimelineItem::Notice(notice) => notice.level == TimelineItemNoticeLevel::Error,
        _ => false,
    };
    items
        .iter()
        .enumerate()
        .filter(|(at, item)| *at >= start || told(item))
        .map(|(_, item)| item.clone())
        .collect()
}
