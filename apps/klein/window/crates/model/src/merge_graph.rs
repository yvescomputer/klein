//! `merge-graph.ts`: what the merge card says of a branch, and the small graph beside it.

use klein_wire::{MergeLane, MergePreview, MergeState};
use std::collections::HashSet;

use crate::js;
use crate::time::{self, DAY, HOUR, MINUTE};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MergeTone {
    Branch,
    Base,
    Clean,
    Conflict,
    Dirty,
    Quiet,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Lane {
    Tip,
    Fork,
    More,
    Branch,
    Base,
}

/// A row of the merge graph, top to bottom.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeRow {
    pub key: String,
    pub lane: Lane,
    pub title: String,
    /// A commit's short hash and age, each in its own column so they line up.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub age: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pill: Option<String>,
    pub tone: MergeTone,
}

impl MergeRow {
    /// Tip and fork sit on the trunk; a base commit sits on the other lane.
    pub fn on_base(&self) -> bool {
        self.lane == Lane::Base
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeCopy {
    pub status: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub aside: Option<String>,
    pub tone: MergeTone,
}

fn ago(at_seconds: f64, now: f64) -> String {
    let elapsed = now - at_seconds * 1_000.0;
    let whole = |unit: f64| js::number((elapsed / unit).floor());
    if elapsed < MINUTE {
        "now".to_owned()
    } else if elapsed < HOUR {
        format!("{}m", whole(MINUTE))
    } else if elapsed < DAY {
        format!("{}h", whole(HOUR))
    } else if elapsed < 14.0 * DAY {
        format!("{}d", whole(DAY))
    } else {
        time::month_day(&time::local(at_seconds * 1_000.0))
    }
}

fn commits(count: f64) -> String {
    format!(
        "{} {}",
        js::number(count),
        if count == 1.0 { "commit" } else { "commits" }
    )
}

/// The line under the graph, and a second one when committing still leaves a conflict.
pub fn merge_copy(preview: &MergePreview) -> MergeCopy {
    let base = &preview.base;
    let conflict = (preview.state == MergeState::Conflict).then(|| match preview.conflict_count {
        1.0 => format!("1 conflict with {base}"),
        count => format!("{} conflicts with {base}", js::number(count)),
    });
    let only = |status: String, tone| MergeCopy {
        status,
        aside: None,
        tone,
    };
    if preview.dirty {
        let tone = if conflict.is_some() {
            MergeTone::Conflict
        } else {
            MergeTone::Dirty
        };
        return MergeCopy {
            status: "Commit the last changes".to_owned(),
            aside: conflict,
            tone,
        };
    }
    if let Some(conflict) = conflict {
        return only(conflict, MergeTone::Conflict);
    }
    if preview.state == MergeState::UnknownWord {
        return only(
            "Couldn't check whether this merges cleanly".to_owned(),
            MergeTone::Quiet,
        );
    }
    match (preview.ahead == 0.0, preview.behind > 0.0) {
        (true, true) => only(
            format!(
                "{base} has this branch, and {} since",
                commits(preview.behind)
            ),
            MergeTone::Quiet,
        ),
        (true, false) => only(
            format!("{base} already has everything on this branch"),
            MergeTone::Quiet,
        ),
        (false, true) => only(format!("Merges cleanly into {base}"), MergeTone::Clean),
        (false, false) => only(format!("Ready to merge into {base}"), MergeTone::Clean),
    }
}

/// Rows for the graph. Empty when the branch is already contained and there's nothing uncommitted and nothing new on the
/// base: the status line is enough.
pub fn merge_rows(preview: &MergePreview, now: f64) -> Vec<MergeRow> {
    let MergePreview {
        base, state, dirty, ..
    } = preview;
    if preview.ahead == 0.0 && preview.behind == 0.0 && !dirty && *state != MergeState::UnknownWord
    {
        return Vec::new();
    }
    let plain = |key: &str, lane, title, tone| MergeRow {
        key: key.to_owned(),
        lane,
        title,
        hash: None,
        age: None,
        pill: None,
        tone,
    };
    let title = if *dirty {
        "Uncommitted changes".to_owned()
    } else if *state == MergeState::Conflict {
        format!("Conflicts with {base}")
    } else if preview.ahead == 0.0 {
        format!("{base} moved")
    } else {
        format!("Merge into {base}")
    };
    let tone = match state {
        MergeState::Conflict => MergeTone::Conflict,
        _ if *dirty => MergeTone::Dirty,
        MergeState::Clean => MergeTone::Clean,
        _ => MergeTone::Quiet,
    };
    let mut rows = vec![plain("tip", Lane::Tip, title, tone)];
    // The branch's name is the panel's heading; a pill only tells the lanes apart.
    let two_lanes = preview
        .commits
        .iter()
        .any(|commit| commit.lane == MergeLane::Base);
    let (mut branch_seen, mut base_seen) = (false, false);
    for commit in &preview.commits {
        let on_base = commit.lane == MergeLane::Base;
        let seen = std::mem::replace(
            if on_base {
                &mut base_seen
            } else {
                &mut branch_seen
            },
            true,
        );
        rows.push(MergeRow {
            key: commit.hash.clone(),
            lane: if on_base { Lane::Base } else { Lane::Branch },
            title: commit.subject.clone(),
            hash: Some(commit.hash.clone()),
            age: Some(ago(commit.at, now)),
            pill: (!seen && two_lanes)
                .then(|| if on_base { base } else { &preview.branch }.clone()),
            tone: if on_base {
                MergeTone::Base
            } else {
                MergeTone::Branch
            },
        });
    }
    // Older than everything shown, so they sit between the last commit and the fork.
    if preview.omitted > 0.0 {
        let earlier = commits(preview.omitted).replacen(' ', " earlier ", 1);
        rows.push(plain("more", Lane::More, earlier, MergeTone::Quiet));
    }
    rows.push(plain(
        "fork",
        Lane::Fork,
        format!("Cut from {base}"),
        MergeTone::Quiet,
    ));
    rows
}

/// What to ask the agent: merge the base into this branch and keep both sides.
pub fn resolve_prompt(preview: &MergePreview) -> String {
    let MergePreview {
        base,
        branch,
        conflicts,
        ..
    } = preview;
    let paths: Vec<&str> = conflicts
        .iter()
        .map(|conflict| conflict.path.as_str())
        .collect();
    let place = if paths.is_empty() {
        "the conflicting files".to_owned()
    } else {
        paths.join(", ")
    };
    let authors: HashSet<&str> = conflicts
        .iter()
        .filter_map(|conflict| conflict.author.as_deref())
        .collect();
    let who = match authors.iter().next().filter(|_| authors.len() == 1) {
        Some(author) => format!("{author} changed the same lines on {base}"),
        None => format!("{base} changed the same lines"),
    };
    format!(
        "Merge `{base}` into `{branch}` and resolve the conflicts in {place}. {who} while this branch was out. Keep both sides' intent."
    )
}

pub const MERGE_ROW: f64 = 28.0;
pub const MERGE_RAIL: f64 = 36.0;
const TRUNK: f64 = 10.0;
const SPUR: f64 = 24.0;

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergeDot {
    pub key: String,
    pub x: f64,
    pub y: f64,
    pub tone: MergeTone,
    pub tip: bool,
}

/// The lines as SVG path data, and the dots on them.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MergePaths {
    pub width: f64,
    pub height: f64,
    pub trunk: String,
    /// The other lane, and the curve that joins it to the tip once the merge is clean.
    pub branches: Vec<String>,
    pub dots: Vec<MergeDot>,
}

fn y_of(index: usize) -> f64 {
    index as f64 * MERGE_ROW + MERGE_ROW / 2.0
}

fn curve(from: f64, to: f64, y: f64) -> String {
    let mid = (from + to) / 2.0;
    format!("M {from} {y} C {mid} {y}, {mid} {y}, {to} {y}")
}

/// The trunk, and a second lane for commits that landed on the base. `join` draws that lane up into the tip: the merge
/// is clean, so the lines meet.
pub fn merge_paths(rows: &[MergeRow], join: bool) -> MergePaths {
    let trunk = match rows.len() {
        0 | 1 => String::new(),
        count => format!("M {TRUNK} {} L {TRUNK} {}", y_of(0), y_of(count - 1)),
    };
    let mut branches = Vec::new();
    let mut from = 0;
    for run in rows.chunk_by(|a, b| a.on_base() == b.on_base()) {
        let (top, bottom) = (y_of(from), y_of(from + run.len() - 1));
        from += run.len();
        if !run[0].on_base() {
            continue;
        }
        if run.len() > 1 {
            branches.push(format!("M {SPUR} {top} L {SPUR} {bottom}"));
        }
        branches.push(curve(TRUNK, SPUR, bottom));
        if join {
            let tip = y_of(0);
            let mid = (top + tip) / 2.0;
            branches.push(format!(
                "M {SPUR} {top} C {SPUR} {mid}, {TRUNK} {mid}, {TRUNK} {tip}"
            ));
        }
    }
    // The elided commits get no dot: the bare stretch of line stands for them.
    let dots = rows
        .iter()
        .enumerate()
        .filter(|(_, row)| row.lane != Lane::More)
        .map(|(index, row)| MergeDot {
            key: row.key.clone(),
            x: if row.on_base() { SPUR } else { TRUNK },
            y: y_of(index),
            tone: row.tone,
            tip: row.lane == Lane::Tip,
        });
    MergePaths {
        width: MERGE_RAIL,
        height: rows.len().max(1) as f64 * MERGE_ROW,
        trunk,
        branches,
        dots: dots.collect(),
    }
}

/// Changes when the picture does, so the line draws again only then.
pub fn merge_signature(preview: &MergePreview) -> String {
    let hashes: Vec<&str> = preview
        .commits
        .iter()
        .map(|commit| commit.hash.as_str())
        .collect();
    format!(
        "{}:{}:{}",
        preview.state.as_str(),
        if preview.dirty { "d" } else { "" },
        hashes.join(",")
    )
}
