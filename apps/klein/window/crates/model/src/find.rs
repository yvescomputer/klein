//! `find.ts`: finding a text in a chat: what the thread draws, as stretches of text, and where a query is in them.
//!
//! Every place here counts bytes of the text as it is written, not of its lower-cased copy.

use klein_wire::{FoundMessage, FoundMessageRole, PermissionKind, RunStatus, ToolKind};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::{Arc, LazyLock, OnceLock};

use crate::diff::{LineKind, MAX_ROWS, parse_patch};
use crate::items::*;
use crate::js::{self, re};
use crate::reveal as reveal_id;
use crate::shared::passages::drawn_prompt;
use crate::shared::search_snippet::search_snippet;
use crate::weak::WeakMap;
use crate::workflows::{run_title, workflow_groups};
use crate::workgroups::*;

/// A text in lower case, which can be longer or shorter than the text, and where each of its places was.
#[derive(Debug, Clone, Default)]
struct Folded {
    text: String,
    /// Where a place in `text` (first) is in the original (second), at every character after which the two differ.
    shifts: Vec<(usize, usize)>,
}

impl Folded {
    fn new(source: &str) -> Self {
        let text = source.to_lowercase();
        let mut shifts = Vec::new();
        if !source.is_ascii() {
            let (mut lower, mut upper) = (0, 0);
            for char in source.chars() {
                let (wide, was) = (
                    char.to_lowercase().map(char::len_utf8).sum::<usize>(),
                    char.len_utf8(),
                );
                lower += wide;
                upper += was;
                if wide != was {
                    shifts.push((lower, upper));
                }
            }
        }
        Self { text, shifts }
    }

    /// The place in the original text of one in `text`. In the middle of a letter that grew it is before that letter.
    fn origin(&self, at: usize) -> usize {
        match self
            .shifts
            .partition_point(|(lower, _)| *lower <= at)
            .checked_sub(1)
        {
            Some(index) => {
                let (lower, upper) = self.shifts[index];
                let place = upper + (at - lower);
                self.shifts
                    .get(index + 1)
                    .map_or(place, |(_, next)| place.min(*next))
            }
            None => self.shifts.first().map_or(at, |(_, next)| at.min(*next)),
        }
    }
}

/// A stretch of a chat that find searches: one piece of text the thread draws in one element. `reveal` lists the
/// disclosures it sits behind, outermost first, so a match in it can be brought out.
#[derive(Debug, Clone, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindSegment {
    pub id: String,
    pub text: String,
    pub reveal: Vec<String>,
    /// The element shows `text` character for character, so a match's place finds it on screen. Markdown is drawn from
    /// its source, which isn't.
    pub exact: bool,
    #[serde(skip)]
    folded: OnceLock<Folded>,
}

impl PartialEq for FindSegment {
    fn eq(&self, other: &Self) -> bool {
        (&self.id, &self.text, &self.reveal, self.exact)
            == (&other.id, &other.text, &other.reveal, other.exact)
    }
}

impl FindSegment {
    pub fn new(
        id: impl Into<String>,
        text: impl Into<String>,
        reveal: &[String],
        exact: bool,
    ) -> Self {
        Self {
            id: id.into(),
            text: text.into(),
            reveal: reveal.to_vec(),
            exact,
            folded: OnceLock::new(),
        }
    }

    fn folded(&self) -> &Folded {
        self.folded.get_or_init(|| Folded::new(&self.text))
    }
}

pub type Segments = Vec<Arc<FindSegment>>;

/// One occurrence of the query: in which segment, where, and its place among that segment's matches.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindMatch {
    pub segment: usize,
    pub start: usize,
    pub occurrence: usize,
}

/// Markdown as it reads once drawn, near enough to count matches the way the reader sees them: link targets, fences and
/// emphasis marks drop out. Places don't survive this; a match in markdown is found on screen by its place among the
/// segment's matches instead.
pub fn markdown_search_text(text: &str) -> String {
    let text = re!(r"(?m)^ {0,3}\[[^\]\n]+\]:[ \t]*\S.*").replace_all(text, "");
    let text = re!(r"(?m)^ {0,3}(?:`{3,}|~{3,}).*").replace_all(&text, "");
    let text = re!(r"!\[([^\]\n]*)\]\([^)\n]*\)").replace_all(&text, "$1");
    let text = re!(r"\[([^\]\n]*)\]\([^)\n]*\)").replace_all(&text, "$1");
    let text = re!(r"<((?:https?|mailto):[^>\s]+)>").replace_all(&text, "$1");
    let text = re!(r"</?[a-zA-Z][^<>]*>").replace_all(&text, "");
    let text = re!(r"(?m)^ {0,3}#{1,6}[ \t]+").replace_all(&text, "");
    let text = re!(r"(?m)^ {0,3}>[ \t]?").replace_all(&text, "");
    let text = re!(r"\*\*|__|~~|`").replace_all(&text, "");
    let text = re!(r"\\([\\`*_{}\[\]()#+\-.!|>~])").replace_all(&text, "$1");
    re!(r"&(amp|lt|gt|quot|#39);")
        .replace_all(&text, |found: &regex::Captures| match &found[1] {
            "amp" => "&",
            "lt" => "<",
            "gt" => ">",
            "quot" => "\"",
            _ => "'",
        })
        .into_owned()
}

/// A patch's lines as the diff view draws them, one per row: no headers, no +/- column.
pub fn patch_search_text(patch: &str) -> String {
    let lines = parse_patch(patch)
        .into_iter()
        .filter(|line| line.kind != LineKind::Hunk);
    lines
        .map(|line| if line.text.is_empty() { " " } else { line.text })
        .collect::<Vec<_>>()
        .join("\n")
}

/// An item's segments, kept with the item: a streamed token rebuilds only the row it lands in.
fn cached(item: &Item, key: &str, build: impl FnOnce() -> Segments) -> Segments {
    static KEPT: LazyLock<WeakMap<TimelineItem, (Arc<str>, Segments)>> =
        LazyLock::new(WeakMap::new);
    if let Some((_, segments)) = KEPT.get(item).filter(|(kept, _)| **kept == *key) {
        return segments;
    }
    let segments = build();
    KEPT.set(item, (key.into(), segments.clone()));
    segments
}

/// Where a row sits and the paths it's shown against: a row cached under another key is built again.
fn cache_key(reveal: &[String], base: &PathBase) -> String {
    let or_none = |path: &Option<String>| path.clone().unwrap_or_default();
    format!(
        "{}\0{}\0{}",
        reveal.join("\n"),
        or_none(&base.cwd),
        or_none(&base.home)
    )
}

fn push(out: &mut Segments, id: String, text: impl Into<String>, reveal: &[String], exact: bool) {
    let text = text.into();
    if !js::is_blank(&text) {
        out.push(Arc::new(FindSegment::new(id, text, reveal, exact)));
    }
}

fn within(reveal: &[String], id: String) -> Vec<String> {
    let mut inside = reveal.to_vec();
    inside.push(id);
    inside
}

fn tool_segments(item: &ToolItem, reveal: &[String], base: &PathBase) -> Segments {
    let files = change_paths(item);
    let detail = if files.len() > 1 {
        pluralize(files.len(), "file")
    } else {
        tool_detail(item, base)
    };
    let inside = within(reveal, reveal_id::tool(&item.id));
    let mut out = Vec::new();
    push(
        &mut out,
        format!("{}:detail", item.id),
        detail,
        reveal,
        true,
    );
    if let Some(plan) = tool_plan(item) {
        push(
            &mut out,
            format!("{}:plan", item.id),
            markdown_search_text(&plan),
            &inside,
            false,
        );
        return out;
    }
    let diffs = if item.tool_kind == ToolKind::FileEdit {
        edit_diffs(&item.input)
    } else {
        None
    };
    let command = if item.tool_kind == ToolKind::Shell {
        tool_command(item)
    } else {
        String::new()
    };
    let body = if !item.output.is_empty() {
        item.output.clone()
    } else if !command.is_empty() || diffs.is_some() {
        String::new()
    } else {
        extra_input(item)
    };
    if diffs.is_none() || (item.status == RunStatus::Error && !body.is_empty()) {
        push(
            &mut out,
            format!("{}:command", item.id),
            command,
            &inside,
            true,
        );
        push(&mut out, format!("{}:output", item.id), body, &inside, true);
    }
    let diffs = diffs.unwrap_or_default();
    for (index, diff) in diffs.iter().enumerate() {
        let id = format!("{}:diff:{index}", item.id);
        if let Some(path) = diff.path.as_ref().filter(|_| diffs.len() > 1) {
            push(
                &mut out,
                format!("{id}:path"),
                short_path(path, base),
                &inside,
                true,
            );
        }
        let inside = within(&inside, reveal_id::diff(&id));
        push(&mut out, id, patch_search_text(&diff.patch), &inside, false);
    }
    out
}

/// A turn's changes card: each listed file's path, and its diff once that file is opened.
fn changes_segments(row: &ChangesItem, reveal: &[String]) -> Segments {
    let card = within(reveal, reveal_id::changes(&row.id));
    let mut out = Vec::new();
    for file in row.files.iter().take(MAX_ROWS) {
        let id = format!("{}:{}", row.id, file.path);
        push(&mut out, id.clone(), file.path.as_str(), &card, true);
        if file.binary != Some(true) && !file.patch.is_empty() {
            let diff = format!("{id}:diff");
            let inside = within(
                &within(&card, reveal_id::change_file(&row.id, &file.path)),
                reveal_id::diff(&diff),
            );
            push(
                &mut out,
                diff,
                patch_search_text(&file.patch),
                &inside,
                false,
            );
        }
    }
    out
}

fn reasoning_segments(item: &ReasoningItem, reveal: &[String]) -> Segments {
    let mut out = Vec::new();
    let inside = within(reveal, reveal_id::thought(&item.id));
    push(
        &mut out,
        item.id.clone(),
        markdown_search_text(&item.text),
        &inside,
        false,
    );
    out
}

fn group_segments(row: &WorkGroupRow, reveal: &[String], base: &PathBase) -> Segments {
    let inside = within(reveal, reveal_id::group(&row.id));
    let key = cache_key(&inside, base);
    let of = |entry: &Item| match &**entry {
        TimelineItem::Tool(tool) => cached(entry, &key, || tool_segments(tool, &inside, base)),
        TimelineItem::Reasoning(thought) => {
            cached(entry, &key, || reasoning_segments(thought, &inside))
        }
        _ => Vec::new(),
    };
    row.entries.iter().flat_map(of).collect()
}

fn subagent_segments(item: &SubagentItem, reveal: &[String], base: &PathBase) -> Segments {
    let mut out = Vec::new();
    // The thread names a run and its agents; what they did is in the side panel.
    if let Some(run) = &item.workflow {
        let id = |item: &SubagentItem| format!("{}:task", item.id);
        let inside = within(reveal, reveal_id::agent(&item.id));
        push(&mut out, id(item), run_title(item, run), reveal, true);
        for agent in workflow_groups(item).iter().flat_map(|group| &group.agents) {
            let name = agent.name.as_deref().unwrap_or("Subagent");
            push(&mut out, id(agent), name, &inside, true);
        }
        return out;
    }
    push(
        &mut out,
        format!("{}:task", item.id),
        item.task.clone().unwrap_or_default(),
        reveal,
        true,
    );
    let inside = within(reveal, reveal_id::agent(&item.id));
    let summary = if item.status == RunStatus::Running {
        None
    } else {
        subagent_summary(item)
    };
    if let Some(summary) = &summary {
        push(
            &mut out,
            format!("{}:summary", item.id),
            markdown_search_text(summary.text),
            &inside,
            false,
        );
    }
    let rows = match summary.and_then(|summary| summary.from) {
        Some(from) => group_timeline(
            &item
                .items
                .iter()
                .filter(|child| child.id() != from)
                .cloned()
                .collect::<Vec<_>>(),
        ),
        None => group_timeline(&item.items),
    };
    for child in &rows {
        out.extend(row_segments(child, &inside, base, true, false));
    }
    out
}

/// What a message says once drawn: a prompt with its quotes, a reply without its markdown.
fn message_text(item: &TimelineItem) -> Option<String> {
    match item {
        TimelineItem::Assistant(item) => Some(markdown_search_text(&item.text)),
        TimelineItem::User(item) => Some(drawn_prompt(
            &item.text,
            item.references.as_deref().unwrap_or_default(),
        )),
        TimelineItem::Steer(item) => Some(drawn_prompt(
            &item.text,
            item.references.as_deref().unwrap_or_default(),
        )),
        _ => None,
    }
}

/// What one row of the thread draws, as segments. `kept` is whether reasoning stays once it settles (inside a turn's
/// work or a subagent) rather than fading out; `answerable` whether an approval card is drawn at all.
fn row_segments(
    row: &TimelineRow,
    reveal: &[String],
    base: &PathBase,
    kept: bool,
    answerable: bool,
) -> Segments {
    if let Some(group) = row.group() {
        return group_segments(group, reveal, base);
    }
    let Some(item) = row.item() else {
        return Vec::new();
    };
    let id = || item.id().to_owned();
    let build = || {
        let mut out = Vec::new();
        match &**item {
            TimelineItem::User(_) | TimelineItem::Steer(_) | TimelineItem::Assistant(_) => {
                let exact = !matches!(&**item, TimelineItem::Assistant(_));
                push(
                    &mut out,
                    id(),
                    message_text(item).unwrap_or_default(),
                    reveal,
                    exact,
                );
            }
            TimelineItem::Reasoning(thought) => out = reasoning_segments(thought, reveal),
            TimelineItem::Tool(_) | TimelineItem::Other(_) => {}
            TimelineItem::Subagent(agent) => out = subagent_segments(agent, reveal, base),
            TimelineItem::Plan(plan) => {
                for (index, step) in plan.steps.iter().enumerate() {
                    push(
                        &mut out,
                        format!("{}:{index}", plan.id),
                        step.text.as_str(),
                        reveal,
                        true,
                    );
                }
            }
            TimelineItem::Notice(notice) => {
                let inside = within(reveal, reveal_id::details(&notice.id));
                push(&mut out, id(), notice.message.as_str(), &inside, true);
            }
            TimelineItem::Changes(changes) => out = changes_segments(changes, reveal),
            TimelineItem::Permission(permission) => {
                let request = &permission.request;
                let said = [&request.command, &request.detail]
                    .into_iter()
                    .find(|text| js::truthy(text));
                push(
                    &mut out,
                    format!("{}:title", permission.id),
                    request.title.as_str(),
                    reveal,
                    true,
                );
                let said = said.and_then(Option::as_deref).unwrap_or_default();
                push(
                    &mut out,
                    format!("{}:command", permission.id),
                    said,
                    reveal,
                    true,
                );
            }
        }
        out
    };
    match &**item {
        TimelineItem::Reasoning(_) if !kept => return Vec::new(),
        TimelineItem::Tool(_) | TimelineItem::Other(_) => return Vec::new(),
        TimelineItem::Permission(permission) => {
            let request = &permission.request;
            // A question draws its own card; its prompts are read there, not searched.
            let asks = request.kind == PermissionKind::Question
                && request
                    .questions
                    .as_ref()
                    .is_some_and(|questions| !questions.is_empty());
            if !answerable || asks {
                return Vec::new();
            }
        }
        _ => {}
    }
    cached(item, &cache_key(reveal, base), build)
}

/// Every segment of a conversation, in the order the thread draws them. It follows the thread's own layout: a turn's
/// work sits behind its head, tool rows behind their group, a call's output behind its row.
pub fn find_segments(turns: &[Arc<TurnBlock>], base: &PathBase) -> Segments {
    let mut out = Vec::new();
    for turn in turns {
        if let Some(user) = &turn.user {
            out.extend(row_segments(
                &TimelineRow::Item(user.clone()),
                &[],
                base,
                false,
                true,
            ));
        }
        let work: Vec<String> = turn
            .user
            .iter()
            .map(|user| reveal_id::turn(user.id()))
            .collect();
        for row in &turn.work {
            out.extend(row_segments(row, &work, base, turn.user.is_some(), true));
        }
        for row in &turn.tail {
            out.extend(row_segments(row, &[], base, false, true));
        }
    }
    out
}

/// How a query is compared: case folded, as typed otherwise.
pub fn normalize_query(query: &str) -> String {
    query.to_lowercase()
}

/// Every match of `query` across the segments, in reading order, case folded. Not capped: a common letter in a long
/// chat is tens of thousands of matches, a millisecond or two, and stopping early would leave the newest out of reach.
/// Only highlighting them is limited.
pub fn find_matches(segments: &[Arc<FindSegment>], query: &str) -> Vec<FindMatch> {
    let needle = normalize_query(query);
    let mut matches = Vec::new();
    if needle.is_empty() {
        return matches;
    }
    for (index, segment) in segments.iter().enumerate() {
        let folded = segment.folded();
        for (occurrence, (at, _)) in folded.text.match_indices(&needle).enumerate() {
            matches.push(FindMatch {
                segment: index,
                start: folded.origin(at),
                occurrence,
            });
        }
    }
    matches
}

/// The next (1) or previous (-1) match from `index`, wrapping around either end.
pub fn step_match(index: Option<usize>, count: usize, direction: i32) -> Option<usize> {
    if count == 0 {
        return None;
    }
    Some(match index {
        None if direction == 1 => 0,
        None => count - 1,
        Some(index) if direction == 1 => (index + 1) % count,
        Some(index) => (index + count - 1) % count,
    })
}

/// A match by place rather than index, so new output above or below it doesn't move it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindPlace {
    pub segment: String,
    pub start: usize,
}

/// Where a search resumes from: a match's place, or the end of the chat.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum FindOrigin {
    Place(FindPlace),
    End,
}

/// The match to show for a new query: the first one at or after `origin`, wrapping to the top, or the newest one when
/// reading from the end.
pub fn match_from(
    matches: &[FindMatch],
    segments: &[Arc<FindSegment>],
    origin: &FindOrigin,
) -> Option<usize> {
    let last = matches.len().checked_sub(1)?;
    let FindOrigin::Place(place) = origin else {
        return Some(last);
    };
    let Some(at) = segments
        .iter()
        .position(|segment| segment.id == place.segment)
    else {
        return Some(0);
    };
    Some(at_or_after(matches, at, place.start).unwrap_or(0))
}

fn at_or_after(matches: &[FindMatch], segment: usize, start: usize) -> Option<usize> {
    matches
        .iter()
        .position(|found| (found.segment, found.start) >= (segment, start))
}

/// The message a search result stands for, by the id of its row. Search reads the stored transcript, whose messages
/// carry no ids the thread shares, so it is told by its snippet; failing that (a reply the thread holds in parts), it is
/// the first message of that side with the text. `None` when the thread doesn't show the match: it is only in a link's
/// address, say.
pub fn found_message<'a>(items: &'a [Item], found: &FoundMessage) -> Option<&'a str> {
    let needle = normalize_query(&found.query);
    if needle.is_empty() {
        return None;
    }
    let shows = |item: &TimelineItem| {
        message_text(item).is_some_and(|text| text.to_lowercase().contains(&needle))
    };
    let mut first = None;
    for item in items {
        let (text, from_agent) = match &**item {
            TimelineItem::User(item) => (&item.text, false),
            TimelineItem::Steer(item) => (&item.text, false),
            TimelineItem::Assistant(item) => (&item.text, true),
            _ => continue,
        };
        if from_agent != (found.role == FoundMessageRole::Assistant) {
            continue;
        }
        let folded = Folded::new(text);
        let Some(at) = folded.text.find(&needle) else {
            continue;
        };
        let (start, end) = (folded.origin(at), folded.origin(at + needle.len()));
        if search_snippet(text, start, end - start) == found.snippet {
            return shows(item).then(|| item.id());
        }
        if first.is_none() && shows(item) {
            first = Some(item.id());
        }
    }
    first
}

/// A run of text on screen: what it says, and where it starts in its segment's `text` (exact segments).
#[derive(Debug, Clone, PartialEq, Eq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextChunk {
    pub text: String,
    pub at: usize,
    /// A line or block break sits before this chunk: a match can't run across it.
    pub break_before: bool,
}

/// One match on screen, from a place in one chunk to a place in another.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
#[derive(serde::Deserialize)]
pub struct ChunkMatch {
    pub start_chunk: usize,
    pub start_offset: usize,
    pub end_chunk: usize,
    pub end_offset: usize,
    /// Where it starts in the segment's text.
    pub at: usize,
}

/// The query's matches across chunks of drawn text, which may cut a word anywhere (highlighted code, inline formatting)
/// but not across a break.
pub fn locate_in_chunks(chunks: &[TextChunk], query: &str) -> Vec<ChunkMatch> {
    let needle = normalize_query(query);
    if needle.is_empty() || chunks.is_empty() {
        return Vec::new();
    }
    // One string with a newline for each break, and where each chunk starts in it.
    let mut joined = String::new();
    let mut starts = Vec::with_capacity(chunks.len());
    for chunk in chunks {
        if chunk.break_before && !joined.is_empty() {
            joined.push('\n');
        }
        starts.push(joined.len());
        joined.push_str(&chunk.text);
    }
    let folded = Folded::new(&joined);
    let found = folded.text.match_indices(&needle).map(|(at, _)| {
        let (start, end) = (folded.origin(at), folded.origin(at + needle.len()));
        let start_chunk = starts
            .partition_point(|from| *from <= start)
            .saturating_sub(1);
        let end_chunk = starts.partition_point(|from| *from < end).saturating_sub(1);
        let start_offset = start - starts[start_chunk];
        ChunkMatch {
            start_chunk,
            start_offset,
            end_chunk,
            end_offset: end - starts[end_chunk],
            at: chunks[start_chunk].at + start_offset,
        }
    });
    found.collect()
}

/// Which of a segment's on-screen matches is `found`: the one at the same place where the element shows its text as is
/// (none while that part isn't drawn yet), else the one in the same place in the order.
pub fn pick_on_screen(on_screen: &[ChunkMatch], found: &FindMatch, exact: bool) -> Option<usize> {
    let last = on_screen.len().checked_sub(1)?;
    if exact {
        return on_screen
            .iter()
            .position(|candidate| candidate.at == found.start);
    }
    Some(found.occurrence.min(last))
}

/// The index of the match at `place` among `matches`, or of the next one after it when its text is gone; `None` with
/// nothing to point at. `positions` is where each segment is, by id.
pub fn place_index(
    place: Option<&FindPlace>,
    matches: &[FindMatch],
    positions: &HashMap<String, usize>,
) -> Option<usize> {
    let (place, last) = (place?, matches.len().checked_sub(1)?);
    let Some(at) = positions.get(&place.segment) else {
        return Some(0);
    };
    Some(at_or_after(matches, *at, place.start).unwrap_or(last))
}

/// Whether the bar should show a new query's first match: once the deferred search has caught up with what's typed (a
/// stale one, kept from before the bar closed, would open folds for text no longer wanted), and only once per query, so
/// output arriving under it doesn't move the view.
pub fn fresh_query(open: bool, query: &str, search: &str, searched: &str) -> bool {
    open && search == query && search != searched
}

/// "3 of 12", "12 matches" before one is picked, or "No matches".
pub fn match_label(index: Option<usize>, count: usize) -> String {
    match index {
        _ if count == 0 => "No matches".to_owned(),
        None => pluralize_as(count, "match", "matches"),
        Some(index) => format!("{} of {count}", index + 1),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn places_hold_where_lower_case_changes_a_letters_size() {
        let segment = Arc::new(FindSegment::new(
            "a",
            "\u{130}x STRASSE \u{1e9e} end",
            &[],
            true,
        ));
        let at = |query| find_matches(std::slice::from_ref(&segment), query)[0].start;
        assert_eq!(&segment.text[at("x")..at("x") + 1], "x");
        assert_eq!(&segment.text[at("END")..], "end");
        assert_eq!(&segment.text[at("\u{df}")..][..3], "\u{1e9e}");
    }
}
