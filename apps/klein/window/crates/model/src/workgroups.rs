//! `workgroups.ts`: a timeline's items as the rows and turns a chat draws, and what a tool row says.

use indexmap::{IndexMap, IndexSet};
use klein_wire::{RunStatus, ToolKind, WorkflowInfoType};
use serde::ser::{Serialize, SerializeMap, Serializer};
use serde_json::{Map, Value};
use std::borrow::Cow;
use std::collections::HashMap;
use std::sync::Arc;

use crate::items::*;
use crate::js::{self, re};
use crate::shared::checks::{CheckKind, check_in};
use crate::shared::klein_tools::{klein_tool, klein_tool_detail};
use crate::shared::sites::is_site_tool;
use crate::shared::visualizations::{is_viz_tool, viz_arguments};

// ---- rows -----------------------------------------------------------------------

/// A run of tool calls, with the thoughts between them.
#[derive(Debug, Clone, PartialEq)]
pub struct WorkGroupRow {
    pub id: String,
    pub entries: Vec<Item>,
}

/// A row is cheap to clone. `same` tells whether it is the very same one, which draws the same.
#[derive(Debug, Clone, PartialEq)]
pub enum TimelineRow {
    Group(Arc<WorkGroupRow>),
    Item(Item),
    /// A notice, standing for itself and the identical ones that came straight after it.
    Repeated(Arc<RepeatedNotice>),
}

#[derive(Debug, Clone, PartialEq)]
pub struct RepeatedNotice {
    pub notice: Item,
    pub repeats: usize,
}

impl TimelineRow {
    pub fn id(&self) -> &str {
        match self {
            Self::Group(group) => &group.id,
            Self::Item(item) => item.id(),
            Self::Repeated(row) => row.notice.id(),
        }
    }

    pub fn kind(&self) -> &'static str {
        match self {
            Self::Group(_) => "group",
            Self::Item(item) => item.kind(),
            Self::Repeated(_) => "notice",
        }
    }

    pub fn group(&self) -> Option<&Arc<WorkGroupRow>> {
        match self {
            Self::Group(group) => Some(group),
            _ => None,
        }
    }

    /// The item it draws, unless it is a group.
    pub fn item(&self) -> Option<&Item> {
        match self {
            Self::Group(_) => None,
            Self::Item(item) => Some(item),
            Self::Repeated(row) => Some(&row.notice),
        }
    }

    pub fn notice(&self) -> Option<&NoticeItem> {
        self.item()?.notice()
    }

    /// How often a notice was said in a row.
    pub fn repeats(&self) -> usize {
        match self {
            Self::Repeated(row) => row.repeats,
            _ => 1,
        }
    }

    pub fn same(&self, other: &Self) -> bool {
        match (self, other) {
            (Self::Group(a), Self::Group(b)) => Arc::ptr_eq(a, b),
            (Self::Item(a), Self::Item(b)) => Arc::ptr_eq(a, b),
            (Self::Repeated(a), Self::Repeated(b)) => Arc::ptr_eq(a, b),
            _ => false,
        }
    }

    fn is(&self, item: &Item) -> bool {
        matches!(self, Self::Item(own) if Arc::ptr_eq(own, item))
    }
}

/// A notice with nothing to act on: one of a run of them says no more than the first.
fn plain_notice(notice: &NoticeItem) -> bool {
    notice.retryable != Some(true)
        && notice.continuable != Some(true)
        && notice.undo_turns.is_none()
        && notice.setup.is_none()
}

/// Folds runs of consecutive tool calls into group rows. Reasoning that follows a tool joins the open group (it streams
/// inline while the group works, and renders nothing once settled); reasoning before any tool stays a top-level row so
/// it never moves mid-stream. Anything else breaks the run.
pub fn group_timeline(items: &[Item]) -> Vec<TimelineRow> {
    let mut rows = Vec::new();
    let mut open: Option<WorkGroupRow> = None;
    for item in items {
        match (&**item, &mut open) {
            (TimelineItem::Tool(_) | TimelineItem::Reasoning(_), Some(group)) => {
                group.entries.push(item.clone());
                continue;
            }
            (TimelineItem::Tool(tool), None) => {
                open = Some(WorkGroupRow {
                    id: format!("group-{}", tool.id),
                    entries: vec![item.clone()],
                });
                continue;
            }
            _ => {}
        }
        if let Some(group) = open.take() {
            rows.push(TimelineRow::Group(Arc::new(group)));
        }
        // An agent that repeats a warning (a deprecation on every resume, say) gets one row for it, counted, not a wall
        // of copies.
        if let Some(notice) = item.notice().filter(|notice| plain_notice(notice))
            && let Some(last) = rows.last_mut()
            && last.notice().is_some_and(|last| {
                plain_notice(last) && last.level == notice.level && last.message == notice.message
            })
            && let Some(first) = last.item().cloned()
        {
            *last = TimelineRow::Repeated(Arc::new(RepeatedNotice {
                notice: first,
                repeats: last.repeats() + 1,
            }));
        } else {
            rows.push(TimelineRow::Item(item.clone()));
        }
    }
    rows.extend(open.map(|group| TimelineRow::Group(Arc::new(group))));
    rows
}

/// The new rows, with each group whose calls are unchanged swapped for the one it was before, so a row that is compared
/// by pointer isn't drawn again for every streamed token.
pub fn keep_groups(previous: &[TimelineRow], mut next: Vec<TimelineRow>) -> Vec<TimelineRow> {
    let before: HashMap<&str, &Arc<WorkGroupRow>> = previous
        .iter()
        .filter_map(TimelineRow::group)
        .map(|group| (group.id.as_str(), group))
        .collect();
    if before.is_empty() {
        return next;
    }
    for row in &mut next {
        if let TimelineRow::Group(group) = row
            && let Some(old) = before.get(group.id.as_str())
            && old.entries.len() == group.entries.len()
            && old
                .entries
                .iter()
                .zip(&group.entries)
                .all(|(a, b)| Arc::ptr_eq(a, b))
        {
            *group = Arc::clone(old);
        }
    }
    next
}

/// The failure notice a retry would answer: the last retryable notice, when nothing came after it but other notices and
/// changes cards.
pub fn retryable_notice(rows: &[TimelineRow]) -> Option<&TimelineRow> {
    let last = rows.iter().rfind(|row| {
        row.kind() != "changes"
            && row
                .notice()
                .is_none_or(|notice| notice.retryable == Some(true))
    })?;
    last.notice().map(|_| last)
}

/// Rows that may trail a turn's final reply without displacing it: notices, reasoning, late checklist updates and the
/// changes card that lands once the turn settles.
pub fn trails_reply(row: &TimelineRow) -> bool {
    matches!(row.kind(), "notice" | "reasoning" | "changes" | "plan")
}

/// Whether a row in a turn's work draws anything. Reasoning with no text draws nothing once it settles, and bare tool
/// rows are drawn by their group.
pub fn draws_work(row: &TimelineRow) -> bool {
    match row.item().map(|item| &**item) {
        Some(TimelineItem::Tool(_)) => false,
        Some(TimelineItem::Reasoning(thought)) => thought.streaming || !thought.text.is_empty(),
        _ => true,
    }
}

/// Notices that hold for the chat from here on, so they aren't folded away with the turn's work.
fn stays_in_sight(row: &TimelineRow) -> bool {
    row.notice()
        .is_some_and(|notice| notice.mcp.is_some() || notice.account_switch.is_some())
}

// ---- turns ----------------------------------------------------------------------

/// The prompt heading a block: a `User` or `Steer` item.
pub type TurnHead = Item;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TurnBlock {
    /// The prompt heading the block: the turn's own, or one steered into it, which heads the rest of that turn. `None`
    /// only for rows that precede the first prompt of the timeline.
    pub user: Option<TurnHead>,
    /// The prompt that started the turn: how it ended, and where fork and rewind go.
    pub origin: Option<Item>,
    /// A prompt was steered in after this block, so its work ended then, not with the turn.
    pub cut_at: Option<f64>,
    /// What the turn did before the prompt steered in here: its result covers all of it.
    pub earlier: Vec<Arc<TurnBlock>>,
    /// Everything the turn did before its reply; folded behind "Worked for X".
    pub work: Vec<TimelineRow>,
    /// The ids of those in `work` that came after the reply in `tail`.
    pub late: Vec<String>,
    /// The final reply and anything after it, always visible.
    pub tail: Vec<TimelineRow>,
    pub running: bool,
}

impl TurnBlock {
    /// The prompt that started the turn, as a user item.
    pub fn origin(&self) -> Option<&UserItem> {
        self.origin.as_ref()?.user()
    }
}

#[derive(Default)]
struct Segment {
    user: Option<Item>,
    origin: Option<Item>,
    cut_at: Option<f64>,
    rows: Vec<TimelineRow>,
}

/// Cuts the timeline into turns, one per prompt. Within a turn the final assistant reply (trailing, past only notices
/// and reasoning) plus trailing notices stay in the tail; every earlier row is work that collapses behind the turn's
/// duration head. Subagents and background commands never appear after the final reply and its action icons: anything
/// still running after the turn ends is in the composer's background dock instead. An MCP server's notice is told in one
/// chat and no other, so once the turn is over it goes under the reply rather than behind the head.
pub fn split_turns(rows: &[TimelineRow], running: bool) -> Vec<Arc<TurnBlock>> {
    let mut segments: Vec<Segment> = Vec::new();
    for row in rows {
        match row.item().map(|item| (item, &**item)) {
            Some((item, TimelineItem::User(_))) => segments.push(Segment {
                user: Some(item.clone()),
                origin: Some(item.clone()),
                ..Segment::default()
            }),
            Some((item, TimelineItem::Steer(steer))) => {
                let origin = segments.last_mut().and_then(|last| {
                    last.cut_at = Some(steer.at);
                    last.origin.clone()
                });
                segments.push(Segment {
                    user: Some(item.clone()),
                    origin,
                    ..Segment::default()
                });
            }
            _ => {
                if segments.is_empty() {
                    segments.push(Segment::default());
                }
                if let Some(last) = segments.last_mut() {
                    last.rows.push(row.clone());
                }
            }
        }
    }
    let count = segments.len();
    let mut blocks: Vec<Arc<TurnBlock>> = Vec::with_capacity(count);
    for (index, segment) in segments.into_iter().enumerate() {
        let steered = segment
            .user
            .as_ref()
            .is_some_and(|user| user.steer().is_some());
        let earlier = match blocks.last().filter(|_| steered) {
            Some(before) => before.earlier.iter().chain([before]).cloned().collect(),
            None => Vec::new(),
        };
        blocks.push(Arc::new(block(
            segment,
            earlier,
            running && index + 1 == count,
        )));
    }
    blocks
}

fn block(segment: Segment, earlier: Vec<Arc<TurnBlock>>, running: bool) -> TurnBlock {
    let Segment {
        user,
        origin,
        cut_at,
        mut rows,
    } = segment;
    let last = rows
        .iter()
        .rposition(|row| row.kind() != "subagent" && !trails_reply(row));
    let split = match last.filter(|at| rows[*at].kind() == "assistant") {
        Some(at) => at,
        None => rows
            .iter()
            .rposition(|row| !matches!(row.kind(), "notice" | "changes"))
            .map_or(0, |at| at + 1),
    };
    let mut tail = rows.split_off(split);
    let mut work = rows;
    if !running && work.iter().any(stays_in_sight) {
        let (kept, folded) = work.into_iter().partition(stays_in_sight);
        tail.extend::<Vec<_>>(kept);
        work = folded;
    }
    let mut came_late = Vec::new();
    // Background reports and checklist updates can arrive after the last answer delta. Fold that work without hiding the
    // completed answer.
    if tail
        .iter()
        .any(|row| matches!(row.kind(), "subagent" | "plan"))
    {
        let (late, rest): (Vec<_>, _) = tail
            .into_iter()
            .partition(|row| matches!(row.kind(), "subagent" | "plan"));
        came_late = late.iter().map(|row| row.id().to_owned()).collect();
        work.extend(late);
        tail = rest;
    }
    TurnBlock {
        user,
        origin,
        cut_at,
        earlier,
        work,
        late: came_late,
        tail,
        running,
    }
}

/// A timeline's rows and turns, kept from one state to the next.
#[derive(Debug, Clone)]
pub struct DerivedTurns {
    pub items: Timeline,
    pub running: bool,
    pub rows: Vec<TimelineRow>,
    pub turns: Vec<Arc<TurnBlock>>,
    /// Every turn before the final turn: the very same list while the active turn streams.
    pub settled_turns: Arc<[Arc<TurnBlock>]>,
    /// Where each turn starts in `items`.
    pub turn_item_starts: Arc<[usize]>,
    /// Where each turn starts in `rows`.
    pub turn_row_starts: Arc<[usize]>,
}

fn settled_slice(turns: &[Arc<TurnBlock>]) -> Arc<[Arc<TurnBlock>]> {
    turns[..turns.len().saturating_sub(1)].into()
}

fn starts<'a>(kinds: impl Iterator<Item = &'a str>, offset: usize) -> Vec<usize> {
    let mut starts = Vec::new();
    for (at, kind) in kinds.enumerate() {
        if matches!(kind, "user" | "steer") || at == 0 {
            starts.push(offset + at);
        }
    }
    starts
}

fn last_is(rows: &[TimelineRow], item: &Item) -> bool {
    rows.last().is_some_and(|row| row.is(item))
}

/// A streaming frame in the active turn (a token, tool output, a tool finishing or joining the open group, the final
/// reply starting), without grouping or splitting the turn again.
fn try_tail_update(
    previous: &DerivedTurns,
    items: &Timeline,
    running: bool,
    first_change: usize,
) -> Option<DerivedTurns> {
    let (turn, last_row) = (previous.turns.last()?, previous.rows.last()?);
    if previous.running != running {
        return None;
    }
    let next = items.get(first_change)?;
    let open = last_row
        .group()
        .filter(|_| turn.tail.is_empty() && turn.work.last().is_some_and(|row| row.same(last_row)));
    let joins = matches!(&**next, TimelineItem::Tool(_) | TimelineItem::Reasoning(_));
    let regrouped = |group: &WorkGroupRow, keep: usize| {
        let mut entries = group.entries[..keep].to_vec();
        entries.push(next.clone());
        TimelineRow::Group(Arc::new(WorkGroupRow {
            id: group.id.clone(),
            entries,
        }))
    };
    let mut rows = previous.rows.clone();
    let mut changed = TurnBlock::clone(turn);
    let replace = |list: &mut Vec<TimelineRow>, row: &TimelineRow| {
        list.pop();
        list.push(row.clone());
    };

    if items.len() == previous.items.len() && first_change + 1 == items.len() {
        let was = &previous.items[first_change];
        if was.kind() != next.kind() {
            return None;
        }
        let row = TimelineRow::Item(next.clone());
        if let Some(group) = open.filter(|group| {
            joins
                && group
                    .entries
                    .last()
                    .is_some_and(|last| Arc::ptr_eq(last, was))
        }) {
            let row = regrouped(group, group.entries.len() - 1);
            replace(&mut changed.work, &row);
            replace(&mut rows, &row);
        } else if !last_row.is(was) {
            return None;
        } else {
            match &**next {
                TimelineItem::Assistant(_) if turn.tail.len() == 1 && last_is(&turn.tail, was) => {
                    replace(&mut changed.tail, &row);
                }
                TimelineItem::Reasoning(_) if last_is(&turn.tail, was) => {
                    replace(&mut changed.tail, &row)
                }
                TimelineItem::Reasoning(_) if turn.tail.is_empty() && last_is(&turn.work, was) => {
                    replace(&mut changed.work, &row);
                }
                TimelineItem::Subagent(_) if last_is(&turn.work, was) => {
                    replace(&mut changed.work, &row)
                }
                _ => return None,
            }
            replace(&mut rows, &row);
        }
    } else if items.len() == previous.items.len() + 1 && first_change == previous.items.len() {
        if let Some(group) = open.filter(|_| joins) {
            let row = regrouped(group, group.entries.len());
            replace(&mut changed.work, &row);
            replace(&mut rows, &row);
        } else if next.assistant().is_some() && turn.tail.is_empty() {
            let row = TimelineRow::Item(next.clone());
            changed.tail = vec![row.clone()];
            rows.push(row);
        } else {
            return None;
        }
    } else {
        return None;
    }

    let mut turns = previous.turns.clone();
    turns.pop();
    turns.push(Arc::new(changed));
    Some(DerivedTurns {
        items: items.clone(),
        running,
        rows,
        turns,
        settled_turns: Arc::clone(&previous.settled_turns),
        turn_item_starts: Arc::clone(&previous.turn_item_starts),
        turn_row_starts: Arc::clone(&previous.turn_row_starts),
    })
}

/// The rows and turns of `items`, reusing every unchanged turn and row of `previous`, so a streamed token does no work
/// over the turns before it and a view that compares by pointer skips them.
pub fn derive_turns(
    previous: Option<&DerivedTurns>,
    items: &Timeline,
    running: bool,
) -> DerivedTurns {
    if let Some(previous) =
        previous.filter(|previous| previous.items.same(items) && previous.running == running)
    {
        return previous.clone();
    }
    if let Some(previous) =
        previous.filter(|previous| !previous.turns.is_empty() && !items.is_empty())
    {
        let shorter = previous.items.len().min(items.len());
        let first_change = match items.first_change_since(&previous.items) {
            Some(hint) => hint.min(shorter),
            None => previous
                .items
                .iter()
                .zip(items.iter())
                .take_while(|(a, b)| Arc::ptr_eq(a, b))
                .count(),
        };
        if let Some(next) = try_tail_update(previous, items, running, first_change) {
            return next;
        }

        // A turn can't have changed when the first item of the turn after it is unchanged too: that is what ends it.
        let item_starts = &previous.turn_item_starts;
        let mut keep = 0;
        while keep + 1 < item_starts.len() && item_starts[keep + 1] < first_change {
            keep += 1;
        }
        // A steered block takes its origin and its end from the blocks before it, so go back to the prompt they share.
        while keep > 0
            && items
                .get(item_starts[keep])
                .is_some_and(|item| item.steer().is_some())
        {
            keep -= 1;
        }
        if keep > 0 {
            let (from_item, from_row) = (item_starts[keep], previous.turn_row_starts[keep]);
            let late_rows = keep_groups(
                &previous.rows[from_row..],
                group_timeline(&items[from_item..]),
            );
            let late_turns = split_turns(&late_rows, running);
            let mut turn_item_starts = item_starts[..keep].to_vec();
            turn_item_starts.extend(starts(
                items[from_item..].iter().map(|item| item.kind()),
                from_item,
            ));
            let mut turn_row_starts = previous.turn_row_starts[..keep].to_vec();
            turn_row_starts.extend(starts(late_rows.iter().map(TimelineRow::kind), from_row));
            let only_last = keep + 1 == previous.turns.len() && late_turns.len() == 1;
            let rows = [&previous.rows[..from_row], &late_rows].concat();
            let turns = [&previous.turns[..keep], &late_turns].concat();
            return DerivedTurns {
                items: items.clone(),
                running,
                settled_turns: if only_last {
                    Arc::clone(&previous.settled_turns)
                } else {
                    settled_slice(&turns)
                },
                rows,
                turns,
                turn_item_starts: turn_item_starts.into(),
                turn_row_starts: turn_row_starts.into(),
            };
        }
    }
    let rows = keep_groups(
        previous.map_or(&[], |previous| &previous.rows),
        group_timeline(items),
    );
    let turns = split_turns(&rows, running);
    DerivedTurns {
        items: items.clone(),
        running,
        settled_turns: settled_slice(&turns),
        turn_item_starts: starts(items.iter().map(|item| item.kind()), 0).into(),
        turn_row_starts: starts(rows.iter().map(TimelineRow::kind), 0).into(),
        rows,
        turns,
    }
}

impl Serialize for TimelineRow {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self {
            Self::Group(group) => {
                let mut map = serializer.serialize_map(None)?;
                map.serialize_entry("kind", "group")?;
                map.serialize_entry("id", &group.id)?;
                let entries: Vec<_> = group.entries.iter().map(|entry| &**entry).collect();
                map.serialize_entry("entries", &entries)?;
                map.end()
            }
            Self::Item(item) => item.serialize(serializer),
            Self::Repeated(row) => {
                let mut value = row.notice.to_value();
                value["repeats"] = row.repeats.into();
                value.serialize(serializer)
            }
        }
    }
}

impl Serialize for TurnBlock {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(None)?;
        map.serialize_entry("user", &self.user.as_deref())?;
        map.serialize_entry("origin", &self.origin.as_deref())?;
        if let Some(cut_at) = self.cut_at {
            map.serialize_entry("cutAt", &cut_at)?;
        }
        if !self.earlier.is_empty() {
            map.serialize_entry(
                "earlier",
                &self
                    .earlier
                    .iter()
                    .map(|block| &**block)
                    .collect::<Vec<_>>(),
            )?;
        }
        map.serialize_entry("work", &self.work)?;
        if !self.late.is_empty() {
            map.serialize_entry("late", &self.late)?;
        }
        map.serialize_entry("tail", &self.tail)?;
        map.serialize_entry("running", &self.running)?;
        map.end()
    }
}

// ---- what a tool row says --------------------------------------------------------

/// The call's input when it is text, else the first of `keys` in it that says something. A list's parts are joined.
pub fn input_string<'a>(input: &'a Value, keys: &[&str]) -> Option<Cow<'a, str>> {
    match input {
        Value::String(text) if !text.is_empty() => Some(Cow::Borrowed(text)),
        Value::Object(record) => keys.iter().find_map(|key| match record.get(*key)? {
            Value::String(text) if !text.is_empty() => Some(Cow::Borrowed(text.as_str())),
            Value::Array(parts) if !parts.is_empty() => Some(Cow::Owned(js::join(parts, " "))),
            _ => None,
        }),
        _ => None,
    }
}

/// Where the chat runs, so tool rows can show paths relative to it.
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PathBase {
    pub cwd: Option<String>,
    pub home: Option<String>,
}

/// A path as the user would say it: relative to the project, else under ~.
pub fn short_path(path: &str, base: &PathBase) -> String {
    let under = |folder: &Option<String>| {
        let folder = folder.as_deref()?.trim_end_matches(['/', '\\']);
        let rest = path.strip_prefix(folder).filter(|_| !folder.is_empty())?;
        rest.starts_with(['/', '\\']).then_some(rest)
    };
    if let Some(rest) = under(&base.cwd) {
        return rest[1..].to_owned();
    }
    under(&base.home).map_or_else(|| path.to_owned(), |rest| format!("~{rest}"))
}

/// An MCP tool's server and tool, from Claude's `mcp__server__tool` names.
fn mcp_parts(name: &str) -> Option<(String, String)> {
    let found = re!(r"^mcp__(.+?)__(.+)$").captures(name)?;
    Some((found[1].to_owned(), found[2].replace('_', " ")))
}

/// One line for a tool row: command, path, pattern, or whatever fits. Paths are shortened against `base`.
pub fn tool_detail(item: &ToolItem, base: &PathBase) -> String {
    // A patch is named by the files it touches, over any title it came with.
    let changed = change_paths(item);
    if !changed.is_empty() {
        return changed
            .into_iter()
            .map(|path| short_path(path, base))
            .collect::<Vec<_>>()
            .join(", ");
    }
    // A visualization by its title, not its server and tool.
    if is_viz_tool(&item.name) || is_site_tool(&item.name) {
        return match viz_arguments(&item.input).get("title") {
            Some(Value::String(title)) => title.clone(),
            Some(Value::Array(parts)) => js::join(parts, " "),
            _ => String::new(),
        };
    }
    if let Some(klein) = klein_tool(&item.name, item.title.as_deref()) {
        return klein_tool_detail(&klein, viz_arguments(&item.input));
    }
    if let Some(title) = item.title.as_deref().filter(|title| !title.is_empty()) {
        return short_path(title, base);
    }
    // An MCP call is best named by its server and tool; its input is anyone's guess.
    if item.tool_kind == ToolKind::Mcp
        && let Some((server, tool)) = mcp_parts(&item.name)
    {
        return format!("{server} \u{b7} {tool}");
    }
    if let Some(command) = input_string(&item.input, &["command", "cmd"]) {
        return command.into_owned();
    }
    if let Some(path) = input_string(&item.input, &["path", "file_path", "notebook_path"]) {
        return short_path(&path, base);
    }
    input_string(
        &item.input,
        &["pattern", "query", "url", "skill", "description"],
    )
    .unwrap_or_default()
    .into_owned()
}

/// The last part of a path: the row beneath has the rest.
fn file_name(path: &str) -> &str {
    path.split(['/', '\\'])
        .rfind(|part| !part.is_empty())
        .unwrap_or(path)
}

fn first_line(text: &str) -> &str {
    text.split('\n').next().unwrap_or_default()
}

/// What a running turn is doing right now, in plain words for its one line: "Running tests", "Editing total.ts".
pub fn current_step(rows: &[TimelineRow], base: &PathBase) -> Option<String> {
    let entry = match rows.last()? {
        // Calls made side by side finish in any order: one still going is the step.
        TimelineRow::Group(group) => group
            .entries
            .iter()
            .rfind(|call| {
                call.tool()
                    .is_some_and(|tool| tool.status == RunStatus::Running)
            })
            .or(group.entries.last())?,
        row => row.item()?,
    };
    let tool = match &**entry {
        TimelineItem::Reasoning(thought) if thought.streaming => {
            return Some("Thinking".to_owned());
        }
        TimelineItem::Assistant(reply) if reply.streaming => return Some("Writing".to_owned()),
        TimelineItem::Subagent(card) if card.status == RunStatus::Running => {
            let says = match card.workflow.as_ref().map(|run| &run.r#type) {
                Some(WorkflowInfoType::Swarm) => "Running a swarm",
                Some(WorkflowInfoType::Workflow) => "Running a workflow",
                Some(WorkflowInfoType::Ultra) => "Running agents",
                _ => "Running an agent",
            };
            return Some(says.to_owned());
        }
        TimelineItem::Tool(tool) if tool.status == RunStatus::Running => tool,
        _ => return None,
    };
    // "Using the Browser" is the whole step; the row beneath says what for.
    if klein_tool(&tool.name, tool.title.as_deref()).is_some() {
        return Some(entry_action(tool));
    }
    if tool.tool_kind == ToolKind::Shell {
        match check_in(&tool_command(tool)) {
            Some(CheckKind::Test) => return Some("Running tests".to_owned()),
            Some(CheckKind::Lint) => return Some("Running lint".to_owned()),
            Some(CheckKind::Typecheck) => return Some("Checking types".to_owned()),
            None => {}
        }
        // Claude says what a command is for.
        if tool.input.is_object()
            && let Some(purpose) = input_string(&tool.input, &["description"])
        {
            return Some(first_line(&purpose).to_owned());
        }
    }
    let files = change_paths(tool).len();
    let detail = if files > 1 {
        format!("{files} files")
    } else {
        tool_detail(tool, base)
    };
    let named = if files <= 1 && matches!(tool.tool_kind, ToolKind::FileEdit | ToolKind::FileRead) {
        file_name(&detail)
    } else {
        &detail
    };
    // The line is one step, not the whole script: the row beneath has the rest.
    let action = entry_action(tool);
    let parts = [action.as_str(), first_line(named)];
    Some(
        parts
            .into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" "),
    )
}

/// The agent's latest finished words in a turn's work: they stay in view while the steps after them are folded.
pub fn latest_words(work: &[TimelineRow]) -> Option<&Item> {
    let said = |item: &&Item| {
        item.assistant()
            .is_some_and(|reply| !js::is_blank(&reply.text))
    };
    work.iter().rev().filter_map(TimelineRow::item).find(said)
}

/// Every file a multi-file patch touches (Codex's fileChange `changes`), in order.
pub fn change_paths(item: &ToolItem) -> Vec<&str> {
    if item.tool_kind != ToolKind::FileEdit {
        return Vec::new();
    }
    let changes = item.input.get("changes").and_then(Value::as_array);
    let paths = changes
        .into_iter()
        .flatten()
        .filter_map(|change| change.get("path")?.as_str());
    paths.filter(|path| !path.is_empty()).collect()
}

/// A shell call's command, from its input first: a title may only describe it (OpenCode's bash).
pub fn tool_command(item: &ToolItem) -> String {
    input_string(&item.input, &["command", "cmd"])
        .map_or_else(|| tool_detail(item, &PathBase::default()), Cow::into_owned)
}

/// A plan the agent proposed for approval (Claude's ExitPlanMode), as written.
pub fn tool_plan(item: &ToolItem) -> Option<Cow<'_, str>> {
    (item.name == "ExitPlanMode")
        .then(|| input_string(&item.input, &["plan"]))
        .flatten()
}

/// Whether `extra_input` would have anything, without writing a large input out.
pub fn has_extra_input(item: &ToolItem) -> bool {
    match &item.input {
        Value::Null => false,
        Value::Object(record) => {
            let detail = tool_detail(item, &PathBase::default());
            let told = |value: &Value| {
                value
                    .as_str()
                    .is_some_and(|value| value == detail || Some(value) == item.title.as_deref())
            };
            !record.values().all(told)
        }
        _ => true,
    }
}

/// A call's input as JSON, unless all it holds is what the row already says (a Read's path, a search's pattern): then
/// there's nothing more to show.
pub fn extra_input(item: &ToolItem) -> String {
    if !has_extra_input(item) {
        return String::new();
    }
    serde_json::to_string_pretty(&to_value(&item.input)).unwrap_or_default()
}

// ---- a call's own edits -----------------------------------------------------------

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
#[derive(serde::Deserialize)]
pub struct EditDiff {
    /// The file, for a patch that touches several.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub patch: String,
    /// False when the hunks were made from before/after text and their line numbers would be made up.
    pub numbered: bool,
}

fn before_and_after(record: &Value) -> Option<(&str, &str)> {
    Some((
        record.get("old_string")?.as_str()?,
        record.get("new_string")?.as_str()?,
    ))
}

/// Where a call keeps its before and after.
enum Edits<'a> {
    Patch(&'a str),
    Replace(&'a str, &'a str),
    Many(&'a [Value]),
    Write(&'a str),
    Files(&'a [Value]),
}

fn edits_in(input: &Value) -> Option<Edits<'_>> {
    let record: &Map<String, Value> = input.as_object()?;
    let text = |key: &str| record.get(key).and_then(Value::as_str);
    if let Some(diff) = text("diff").filter(|diff| is_patch(diff)) {
        return Some(Edits::Patch(diff));
    }
    if let Some((before, after)) = before_and_after(input) {
        return Some(Edits::Replace(before, after));
    }
    if let Some(Value::Array(edits)) = record.get("edits") {
        return Some(Edits::Many(edits));
    }
    if let (Some(content), Some(_)) = (text("content"), text("file_path")) {
        return Some(Edits::Write(content));
    }
    record
        .get("changes")?
        .as_array()
        .map(|changes| Edits::Files(changes))
}

/// Codex gives an added or deleted file's content, not a diff of it: true for added, false for deleted.
fn whole_file(change: &Value) -> Option<bool> {
    match change.get("kind")?.get("type")?.as_str()? {
        "add" => Some(true),
        "delete" => Some(false),
        _ => None,
    }
}

fn change_diff(change: &Value) -> Option<&str> {
    let diff = change
        .get("diff")?
        .as_str()
        .filter(|diff| !diff.is_empty())?;
    (is_patch(diff) || whole_file(change).is_some()).then_some(diff)
}

/// Whether `edit_diffs` would have any, without making them.
pub fn has_edit_diffs(input: &Value) -> bool {
    match edits_in(input) {
        None => false,
        Some(Edits::Many(edits)) => edits.iter().any(|edit| before_and_after(edit).is_some()),
        Some(Edits::Files(changes)) => changes.iter().any(|change| change_diff(change).is_some()),
        Some(_) => true,
    }
}

/// A file-edit tool's own before/after, as patches: Claude's Edit and MultiEdit, Write (all new), and providers that
/// put unified diffs on the call, one per file. `None` when the input has none of these.
pub fn edit_diffs(input: &Value) -> Option<Vec<EditDiff>> {
    let made = |lines: Vec<String>| {
        vec![EditDiff {
            path: None,
            patch: lines.join("\n"),
            numbered: false,
        }]
    };
    Some(match edits_in(input)? {
        Edits::Patch(diff) => vec![EditDiff {
            path: None,
            patch: diff.to_owned(),
            numbered: true,
        }],
        Edits::Replace(before, after) => made(whole_hunk(before, after)),
        Edits::Write(content) => made(whole_hunk("", content)),
        Edits::Many(edits) => {
            let pairs = edits.iter().filter_map(before_and_after);
            let lines: Vec<String> = pairs
                .flat_map(|(before, after)| whole_hunk(before, after))
                .collect();
            if lines.is_empty() {
                return None;
            }
            made(lines)
        }
        Edits::Files(changes) => {
            let diffs = changes.iter().filter_map(|change| {
                let diff = change_diff(change)?;
                // A whole file's hunk does start at line 1, so its numbers are real.
                let patch = match whole_file(change).filter(|_| !is_patch(diff)) {
                    Some(true) => whole_hunk("", diff).join("\n"),
                    Some(false) => whole_hunk(diff, "").join("\n"),
                    None => diff.to_owned(),
                };
                let path = change
                    .get("path")
                    .and_then(Value::as_str)
                    .map(str::to_owned);
                Some(EditDiff {
                    path,
                    patch,
                    numbered: true,
                })
            });
            Some(diffs.collect::<Vec<_>>()).filter(|diffs| !diffs.is_empty())?
        }
    })
}

/// Whether text is a unified diff, rather than a file's content.
pub fn is_patch(text: &str) -> bool {
    // `^` with `m` also starts a line after \r, U+2028 and U+2029 in JavaScript, not in this crate.
    re!(r"(?:^|[\n\r\u{2028}\u{2029}])@@ -\d").is_match(text)
}

/// One hunk replacing `before` with `after`, every line prefixed. An empty side counts from line 0, as in a real patch,
/// so a whole new or deleted file's hunk carries true numbers.
pub fn whole_hunk(before: &str, after: &str) -> Vec<String> {
    let lines = |text: &str, sign: &str| -> Vec<String> {
        if text.is_empty() {
            return Vec::new();
        }
        text.strip_suffix('\n')
            .unwrap_or(text)
            .split('\n')
            .map(|line| format!("{sign}{line}"))
            .collect()
    };
    let (removed, added) = (lines(before, "-"), lines(after, "+"));
    let start = |count: usize| count.min(1);
    let head = format!(
        "@@ -{},{} +{},{} @@",
        start(removed.len()),
        removed.len(),
        start(added.len()),
        added.len()
    );
    [head].into_iter().chain(removed).chain(added).collect()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SubagentSummary<'a> {
    pub text: &'a str,
    /// The message the report repeats, which the steps then leave out.
    pub from: Option<&'a str>,
}

/// The protocol's report, else the subagent's last message.
pub fn subagent_summary(item: &SubagentItem) -> Option<SubagentSummary<'_>> {
    let last = item
        .items
        .iter()
        .rev()
        .filter_map(|child| child.assistant())
        .find(|reply| !reply.text.is_empty());
    let report = item
        .summary
        .as_deref()
        .filter(|summary| !summary.is_empty());
    let text = report.or(last.map(|last| last.text.as_str()))?;
    let from = last
        .filter(|last| js::trim(&last.text) == js::trim(text))
        .map(|last| last.id.as_str());
    Some(SubagentSummary { text, from })
}

/// A thought's one-line gist: its leading **heading** where it has one (Codex summaries), else its first line.
pub fn thought_headline(text: &str) -> &str {
    let first = first_line(js::trim(text));
    let heading = re!(r"^\*\*(.+?)\*\*")
        .captures(first)
        .and_then(|found| found.get(1));
    js::trim(heading.map_or_else(
        || js::trim_start(first.trim_start_matches('#')),
        |heading| heading.as_str(),
    ))
}

/// Leading verb for a single tool row, tensed by whether it is still running.
pub fn entry_action(item: &ToolItem) -> String {
    let running = item.status == RunStatus::Running;
    let failed = item.status == RunStatus::Error;
    let tensed = |now: &str, then: &str| if running { now } else { then }.to_owned();
    if is_viz_tool(&item.name) {
        let now = if item.name.ends_with("show_media") {
            "Showing"
        } else {
            "Drawing"
        };
        return tensed(now, if failed { "Couldn't show" } else { "Showed" });
    }
    if is_site_tool(&item.name) {
        return tensed(
            "Publishing",
            if failed {
                "Couldn't publish"
            } else {
                "Published"
            },
        );
    }
    if let Some(klein) = klein_tool(&item.name, item.title.as_deref()) {
        return format!("{} {}", tensed("Using", "Used"), klein.place);
    }
    match &item.tool_kind {
        ToolKind::Shell => tensed("Running", "Ran"),
        ToolKind::FileRead => tensed("Reading", "Read"),
        // A failed edit changed nothing; its error says why.
        ToolKind::FileEdit => tensed("Editing", if failed { "Couldn't edit" } else { "Edited" }),
        ToolKind::Search => tensed("Searching for", "Searched for"),
        ToolKind::Web => match item.input.get("query").and_then(Value::as_str) {
            Some(query) if !query.is_empty() => {
                tensed("Searching the web for", "Searched the web for")
            }
            _ => tensed("Fetching", "Fetched"),
        },
        ToolKind::Mcp => tensed("Using", "Used"),
        ToolKind::Task => tensed("Running agent", "Ran agent"),
        // Agents' bookkeeping tools would otherwise show their raw names.
        _ => match item.name.as_str() {
            "TodoWrite" => tensed("Updating todos", "Updated todos"),
            "TaskCreate" => tensed("Adding a task", "Added a task"),
            "TaskUpdate" => tensed("Updating a task", "Updated a task"),
            "TaskList" => tensed("Checking tasks", "Checked tasks"),
            "TaskGet" => tensed("Checking a task", "Checked a task"),
            "ExitPlanMode" => tensed("Proposing a plan", "Proposed a plan"),
            "ToolSearch" => tensed("Loading tools", "Loaded tools"),
            "Skill" => tensed("Using skill", "Used skill"),
            name => name.to_owned(),
        },
    }
}

/// "1 file", "2 files".
pub fn pluralize(count: usize, singular: &str) -> String {
    pluralize_as(count, singular, &format!("{singular}s"))
}

pub fn pluralize_as(count: usize, singular: &str, plural: &str) -> String {
    format!("{count} {}", if count == 1 { singular } else { plural })
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GroupSummary {
    pub verb: String,
    pub rest: String,
    /// True when `rest` is a path or command that reads better in monospace.
    pub mono: bool,
}

/// The header of a group: "Edited 2 files, explored 3 files, 1 search" once settled, in the present tense while any
/// entry still runs. A group of one tool has that tool's own action and detail.
pub fn summarize_group(entries: &[Item], running: bool, base: &PathBase) -> GroupSummary {
    let tools: Vec<&ToolItem> = entries.iter().filter_map(|entry| entry.tool()).collect();
    let bare = PathBase::default();
    let mut edited: IndexSet<String> = IndexSet::new();
    let mut read: IndexSet<String> = IndexSet::new();
    let (mut unnamed_edits, mut unnamed_reads) = (0, 0);
    let (mut searches, mut lookups, mut commands, mut others) = (0, 0, 0, 0);
    // Calls to Klein's own tools, by what they used.
    let mut places: IndexMap<&str, usize> = IndexMap::new();
    for tool in &tools {
        if let Some(klein) = klein_tool(&tool.name, tool.title.as_deref()) {
            *places.entry(klein.place).or_default() += 1;
            continue;
        }
        match &tool.tool_kind {
            ToolKind::FileEdit => {
                let changed = change_paths(tool);
                let detail = if changed.is_empty() {
                    tool_detail(tool, &bare)
                } else {
                    String::new()
                };
                if !changed.is_empty() {
                    edited.extend(changed.into_iter().map(str::to_owned));
                } else if !detail.is_empty() {
                    edited.insert(detail);
                } else {
                    unnamed_edits += 1;
                }
            }
            ToolKind::FileRead => match tool_detail(tool, &bare) {
                detail if detail.is_empty() => unnamed_reads += 1,
                detail => {
                    read.insert(detail);
                }
            },
            ToolKind::Search => searches += 1,
            ToolKind::Web => lookups += 1,
            ToolKind::Shell => commands += 1,
            _ => others += 1,
        }
    }

    let mut segments: Vec<(&str, String)> = Vec::new();
    let tensed = |now: &'static str, then: &'static str| if running { now } else { then };
    let edits = edited.len() + unnamed_edits;
    if edits > 0 {
        segments.push((tensed("Editing", "Edited"), pluralize(edits, "file")));
    }
    let reads = read.len() + unnamed_reads;
    let explored = [
        (reads > 0).then(|| pluralize(reads, "file")),
        (searches > 0).then(|| pluralize_as(searches, "search", "searches")),
        (lookups > 0).then(|| pluralize(lookups, "web lookup")),
    ];
    let explored: Vec<String> = explored.into_iter().flatten().collect();
    if !explored.is_empty() {
        segments.push((tensed("Exploring", "Explored"), explored.join(", ")));
    }
    if commands > 0 {
        segments.push((tensed("Running", "Ran"), pluralize(commands, "command")));
    }
    for (place, count) in places {
        let rest = if running || count == 1 {
            place.to_owned()
        } else {
            format!("{place} {count} times")
        };
        segments.push((tensed("Using", "Used"), rest));
    }
    if others > 0 {
        segments.push((tensed("Calling", "Called"), pluralize(others, "tool")));
    }

    // One call that touched several files reads as a count, like several calls.
    if let [tool] = tools[..]
        && segments.len() <= 1
        && change_paths(tool).len() <= 1
    {
        let rest = tool_detail(tool, base);
        let mono = !rest.is_empty()
            && matches!(
                tool.tool_kind,
                ToolKind::Shell | ToolKind::FileRead | ToolKind::FileEdit
            );
        return GroupSummary {
            verb: entry_action(tool),
            rest,
            mono,
        };
    }
    let mut segments = segments.into_iter();
    let Some((verb, first)) = segments.next() else {
        return GroupSummary {
            verb: tensed("Working", "Worked").to_owned(),
            rest: String::new(),
            mono: false,
        };
    };
    let rest = segments.fold(first, |rest, (verb, what)| {
        format!("{rest}, {} {what}", verb.to_lowercase())
    });
    GroupSummary {
        verb: verb.to_owned(),
        rest,
        mono: false,
    }
}
