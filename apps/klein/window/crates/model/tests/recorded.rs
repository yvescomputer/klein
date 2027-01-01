//! What the window's own tests asked of the ported modules, as `tools/record.mjs` wrote it down, asked of this crate.

mod common;

use common::{difference, plain_ids};
use jiff::tz::TimeZone;
use klein_model::chat_sort::{Arrangement, Chats};
use klein_model::find::{FindOrigin, FindSegment};
use klein_model::items::{Timeline, to_value};
use klein_model::js::units_at;
use klein_model::palette_rank::Rankable;
use klein_model::panel_surfaces::{PanelAction, PanelState, SingletonKind};
use klein_model::prompt_history::Recall;
use klein_model::shared::passages::Span;
use klein_model::shared::worktree_setup::SetupPhase;
use klein_model::shortcuts::TabShortcut;
use klein_model::sidebar_shelves::Shelf;
use klein_model::state::Tabs;
use klein_model::workgroups::{RepeatedNotice, TimelineRow, TurnBlock, WorkGroupRow};
use klein_model::*;
use serde::Serialize;
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, HashMap};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::{Arc, Mutex};

/// What the tests pass is often only the part of a shape that matters, which Rust can't read.
const UNREADABLE: &str = "unreadable";

/// A value as `T`. What wasn't given is the time, or the empty one of its kind, as the defaults in TypeScript are.
fn read<T: DeserializeOwned>(value: &Value) -> T {
    let given = serde_json::from_value(value.clone());
    let empty = || {
        let empties = [
            json!(time::now()),
            json!(false),
            json!(""),
            json!([]),
            json!({}),
        ];
        empties
            .into_iter()
            .find_map(|empty| serde_json::from_value(empty).ok())
            .filter(|_| value.is_null())
    };
    given
        .or_else(|error| empty().ok_or(error))
        .unwrap_or_else(|error| panic!("{UNREADABLE}: {error}"))
}

fn out(value: impl Serialize) -> Value {
    to_value(&value)
}

fn wired(shape: &(impl Clone + Into<items::TimelineItem>)) -> Value {
    shape.clone().into().to_value()
}

fn standing_name(standing: workflows::Standing) -> String {
    format!("{standing:?}").to_lowercase()
}

/// An object without what isn't there.
fn there(value: Value) -> Value {
    let Value::Object(fields) = value else {
        return value;
    };
    Value::Object(
        fields
            .into_iter()
            .filter(|(_, value)| !value.is_null())
            .collect::<Map<_, _>>(),
    )
}

/// A place in a list, which is -1 in TypeScript where there is none.
fn index(at: Option<usize>) -> Value {
    at.map_or(json!(-1), Value::from)
}

fn range(text: &str, start: usize, end: usize, reference: &Value) -> Value {
    json!({ "start": units_at(text, start), "end": units_at(text, end), "reference": reference })
}

/// The first argument, where the TypeScript gives back the same one and this crate `None`.
fn same(a: &Args, changed: Option<impl Serialize>) -> Value {
    changed.map_or_else(|| a.list[0].clone(), out)
}

fn stack(a: &Args, change: impl FnOnce(&mut Vec<closed_tabs::ClosedBatch>)) -> Value {
    let mut stack = a.get(0);
    change(&mut stack);
    out(stack)
}

fn row(value: &Value) -> TimelineRow {
    if value["kind"] == "group" {
        let entries = Timeline::read(value["entries"].as_array().unwrap()).to_vec();
        return TimelineRow::Group(Arc::new(WorkGroupRow {
            id: read(&value["id"]),
            entries,
        }));
    }
    let item = Timeline::read([value])[0].clone();
    match (value["repeats"].as_u64(), item.notice()) {
        (Some(repeats), Some(_)) => TimelineRow::Repeated(Arc::new(RepeatedNotice {
            notice: item.clone(),
            repeats: repeats as usize,
        })),
        _ => TimelineRow::Item(item),
    }
}

fn row_json(row: &TimelineRow) -> Value {
    if let Some(group) = row.group() {
        return json!({ "kind": "group", "id": group.id, "entries": group.entries.iter().map(|entry| entry.to_value()).collect::<Vec<_>>() });
    }
    let mut value = row
        .item()
        .map(|item| item.to_value())
        .or(row.notice().map(wired))
        .unwrap();
    if row.repeats() > 1 {
        value["repeats"] = row.repeats().into();
    }
    value
}

fn rows_json(rows: &[TimelineRow]) -> Value {
    rows.iter().map(row_json).collect()
}

fn turn(value: &Value) -> Arc<TurnBlock> {
    let item = |value: &Value| {
        value
            .is_object()
            .then(|| Timeline::read([value])[0].clone())
    };
    let list = |value: &Value| value.as_array().cloned().unwrap_or_default();
    Arc::new(TurnBlock {
        user: item(&value["user"]),
        origin: item(&value["origin"]),
        cut_at: value["cutAt"].as_f64(),
        earlier: list(&value["earlier"]).iter().map(turn).collect(),
        work: list(&value["work"]).iter().map(row).collect(),
        late: read(&value["late"]),
        tail: list(&value["tail"]).iter().map(row).collect(),
        running: value["running"] == true,
    })
}

fn turn_json(turn: &TurnBlock) -> Value {
    let item = |item: &Option<items::Item>| item.as_ref().map(|item| item.to_value());
    let mut value = json!({
        "user": item(&turn.user), "origin": item(&turn.origin), "work": rows_json(&turn.work), "tail": rows_json(&turn.tail), "running": turn.running,
    });
    if let Some(at) = turn.cut_at {
        value["cutAt"] = at.into();
    }
    if !turn.late.is_empty() {
        value["late"] = turn.late.clone().into();
    }
    if !turn.earlier.is_empty() {
        value["earlier"] = turn.earlier.iter().map(|turn| turn_json(turn)).collect();
    }
    value
}

fn viz_json(viz: &impl Serialize) -> Value {
    let mut viz = out(viz);
    if let Some(media) = viz.get_mut("media").and_then(Value::as_object_mut) {
        let video = media.remove("video") == Some(Value::Bool(true));
        media.insert(
            "kind".to_owned(),
            if video { "video" } else { "image" }.into(),
        );
    }
    viz
}

fn agents(entries: &[klein_model::agents::AgentEntry]) -> Value {
    let agent = |entry: &klein_model::agents::AgentEntry| {
        there(
            json!({ "item": entry.row().to_value(), "parent": entry.parent().map(wired), "chain": entry.chain }),
        )
    };
    entries.iter().map(agent).collect()
}

fn agent_entries(value: &Value) -> Vec<klein_model::agents::AgentEntry> {
    let entry = |value: &Value| {
        let turn = TurnBlock {
            work: vec![row(value.get("parent").unwrap_or(&value["item"]))],
            ..TurnBlock::default()
        };
        let mut all = klein_model::agents::list_agents(&[Arc::new(turn)]);
        let own = all
            .iter()
            .position(|entry| entry.row().id() == value["item"]["id"]);
        let mut entry = all.remove(own.unwrap());
        entry.chain = read(&value["chain"]);
        entry
    };
    value.as_array().unwrap().iter().map(entry).collect()
}

fn ids(tabs: &[Arc<tab::Tab>]) -> Value {
    tabs.iter().map(|tab| tab.id.as_str()).collect()
}

/// Each chat with its subthreads, in the order listed.
fn families(tabs: &Tabs) -> Vec<Tabs> {
    let groups = state::subthread_groups(tabs);
    let nested = |tab: &Arc<tab::Tab>| {
        groups
            .values()
            .flatten()
            .any(|other| Arc::ptr_eq(other, tab))
    };
    let family = |tab: &Arc<tab::Tab>| {
        let group = tab
            .chat_id
            .as_ref()
            .and_then(|chat| groups.get(chat))
            .into_iter()
            .flatten();
        std::iter::once(tab).chain(group).cloned().collect()
    };
    tabs.iter().filter(|tab| !nested(tab)).map(family).collect()
}

fn family_of(tab: &Arc<tab::Tab>, families: &[Tabs]) -> Tabs {
    families
        .iter()
        .find(|members| members[0].id == tab.id)
        .cloned()
        .unwrap_or_else(|| vec![Arc::clone(tab)])
}

fn shelves_by_id(value: &Value) -> HashMap<String, Shelf> {
    const SHELVES: [Shelf; 6] = [
        Shelf::NeedsYou,
        Shelf::ReadyToReview,
        Shelf::Pinned,
        Shelf::Working,
        Shelf::Active,
        Shelf::Snoozed,
    ];
    let shelf = |name: &Value| {
        SHELVES
            .into_iter()
            .find(|shelf| *name == format!("{shelf:?}"))
            .unwrap()
    };
    value
        .as_object()
        .unwrap()
        .iter()
        .map(|(id, name)| (id.clone(), shelf(name)))
        .collect()
}

const SECTION_NAMES: [&str; 5] = ["needs", "done", "chats", "earlier", "working"];

fn sections(value: &Value, tabs: &Tabs) -> inbox::Sections {
    let mut sections = inbox::Sections::default();
    for (section, name) in inbox::SECTIONS.into_iter().zip(SECTION_NAMES) {
        let listed = value[name].as_array().unwrap().iter();
        *sections.of_mut(section) = listed
            .map(|id| tabs.iter().find(|tab| tab.id == *id).unwrap().clone())
            .collect();
    }
    sections
}

fn sections_json(sections: &inbox::Sections) -> Value {
    let named = inbox::SECTIONS.into_iter().zip(SECTION_NAMES);
    named
        .map(|(section, name)| (name.to_owned(), ids(sections.of(section))))
        .collect::<Map<_, _>>()
        .into()
}

/// An action on the side panel; a tab is named by its place, as its id is made anew.
fn panel_action(action: &Value, panel: &PanelState) -> PanelAction {
    let id = match action["id"].as_u64() {
        Some(at) => panel.surfaces[at as usize].id().to_owned(),
        None => read(&action["id"]),
    };
    let on = |name: &str| action[name] == true;
    match action["type"].as_str().unwrap() {
        "show" => PanelAction::Show(SingletonKind::of(action["kind"].as_str().unwrap()).unwrap()),
        "open-browser" => PanelAction::OpenBrowser {
            url: read(&action["url"]),
            reuse: on("reuse"),
        },
        "open-file" => PanelAction::OpenFile {
            path: read(&action["path"]),
            keep: on("keep"),
        },
        "activate" => PanelAction::Activate(id),
        "close-surface" => PanelAction::CloseSurface(id),
        "close-others" => PanelAction::CloseOthers(id),
        "move" => PanelAction::Move {
            id,
            to: read(&action["to"]),
        },
        "stack" => PanelAction::Stack((!action["id"].is_null()).then_some(id)),
        "maximize" => PanelAction::Maximize(read(&action["on"])),
        "split" => PanelAction::Split(read(&action["ratio"])),
        "keep" => PanelAction::Keep(id),
        "browser-meta" => PanelAction::BrowserMeta {
            id,
            url: read(&action["url"]),
            title: read(&action["title"]),
        },
        "set-open" => PanelAction::SetOpen(on("open")),
        other => unreachable!("{other}"),
    }
}

struct PaletteRow(Value);

impl Rankable for PaletteRow {
    fn group(&self) -> &str {
        self.0["group"].as_str().unwrap()
    }

    fn label(&self) -> &str {
        self.0["label"].as_str().unwrap()
    }

    fn keywords(&self) -> &str {
        self.0["keywords"].as_str().unwrap_or_default()
    }
}

struct Args {
    list: Vec<Value>,
}

impl Args {
    fn get<T: DeserializeOwned>(&self, at: usize) -> T {
        read(self.list.get(at).unwrap_or(&Value::Null))
    }

    fn field<T: DeserializeOwned>(&self, at: usize, name: &str) -> T {
        read(
            self.list
                .get(at)
                .and_then(|value| value.get(name))
                .unwrap_or(&Value::Null),
        )
    }

    fn text(&self, at: usize) -> String {
        self.get(at)
    }

    fn maybe(&self, at: usize) -> Option<String> {
        self.get(at)
    }

    fn index(&self, at: usize) -> Option<usize> {
        self.list[at]
            .as_i64()
            .and_then(|at| usize::try_from(at).ok())
    }

    /// A run of many agents, or one of them.
    fn run(&self, at: usize) -> items::SubagentItem {
        let item = Timeline::read([&self.list[at]])[0].clone();
        item.subagent().expect("a subagent").clone()
    }

    fn timeline(&self, at: usize) -> Timeline {
        self.get(at)
    }

    /// One item as a timeline, or none.
    fn timeline_of(&self, at: usize) -> Timeline {
        Timeline::read(self.list.get(at).filter(|item| item.is_object()))
    }

    fn rows(&self, at: usize) -> Vec<TimelineRow> {
        self.list[at].as_array().unwrap().iter().map(row).collect()
    }

    fn turns(&self, at: usize) -> Vec<Arc<TurnBlock>> {
        self.list
            .get(at)
            .and_then(Value::as_array)
            .into_iter()
            .flatten()
            .map(turn)
            .collect()
    }
}

/// A recorded value as plain JSON: a Set as a list, a Map as an object.
fn plain(value: &Value) -> Value {
    match value {
        Value::Array(entries) => entries.iter().map(plain).collect(),
        Value::Object(fields) => {
            if fields.contains_key("$number") {
                return Value::Null;
            }
            if let Some(entries) = fields.get("$set") {
                return plain(entries);
            }
            if let Some(entries) = fields.get("$map").and_then(Value::as_array) {
                let pair = |entry: &Value| {
                    (
                        entry[0].as_str().unwrap_or_default().to_owned(),
                        plain(&entry[1]),
                    )
                };
                return Value::Object(entries.iter().map(pair).collect());
            }
            if let Some(number) = fields.get("$number").and_then(Value::as_str) {
                return if number == "Infinity" {
                    json!(f64::MAX)
                } else {
                    Value::Null
                };
            }
            Value::Object(
                fields
                    .iter()
                    .map(|(key, value)| (key.clone(), plain(value)))
                    .collect(),
            )
        }
        _ => value.clone(),
    }
}

/// The rest of what the tests left out of a shape, which the types say is always there.
fn rest_of(shape: &str) -> Value {
    match shape {
        "chat" => json!({
            "id": "", "projectId": "", "connectionId": "local", "provider": "claude", "title": "", "createdAt": 0, "updatedAt": 0, "messageCount": 0,
        }),
        "request" => json!({ "id": "", "title": "", "kind": "other" }),
        "attachment" => json!({
            "id": "", "name": "", "path": "", "previewUrl": "", "kind": "file", "mimeType": "", "size": 0,
        }),
        "health" => json!({
            "sampledAt": 0, "platform": "", "arch": "", "cpus": 0, "memoryTotal": 0, "memoryAvailable": 0, "pressure": "available", "reasons": [],
            "agents": 0, "commands": 0, "slots": 0, "compute": false, "specialties": [], "tools": [],
        }),
        "started" => json!({
            "sessionId": "", "chatId": "", "connectionId": "", "projectId": "", "provider": "claude", "cwd": "", "title": "", "transcript": [],
            "modelChangeSupported": false, "modelDiscoverySupported": false, "attachmentsSupported": false, "effortSupported": false, "steering": "none",
            "joinsTurns": false, "local": true, "running": false, "mode": "ask",
        }),
        "checklist" => {
            json!({ "chatId": "", "title": "", "items": [], "source": "user", "version": 0, "agentSyncedVersion": 0, "updatedAt": 0 })
        }
        "step" => json!({ "id": "", "text": "", "status": "pending", "updatedAt": 0 }),
        "file" => json!({ "status": "modified", "additions": 0, "deletions": 0, "patch": "" }),
        "tab" => out(state::draft_tab("", "local")),
        _ => unreachable!(),
    }
}

fn fill(value: &mut Value, shape: &str) {
    match value {
        Value::Array(entries) => entries.iter_mut().for_each(|entry| fill(entry, shape)),
        Value::Object(fields) => {
            let Value::Object(rest) = rest_of(shape) else {
                unreachable!()
            };
            for (key, value) in rest {
                fields.entry(key).or_insert(value);
            }
        }
        _ => {}
    }
}

/// Fills in the shapes a function was given in part.
fn fill_args(name: &str, list: &mut [Value]) {
    let given: &[(usize, &str)] = match name {
        "shared/checks.rememberableCheck" => &[(0, "request")],
        "model-list.draftAgent" => &[(3, "chat")],
        "model-picker.recentModels" => &[(0, "chat")],
        "tab-sidebar.showsBranch" => &[(0, "tab"), (1, "chat")],
        "shared/title.promptTitle" => &[(1, "attachment")],
        "state.initialTimeline" => &[(0, "started")],
        "state.canSleep" => &[(0, "tab")],
        "return-line.whereItStopped" => &[(0, "tab"), (1, "checklist")],
        _ => &[],
    };
    for (at, shape) in given {
        if let Some(value) = list.get_mut(*at) {
            fill(value, shape);
        }
    }
    if name == "return-line.whereItStopped"
        && let Some(steps) = list.get_mut(1).and_then(|list| list.get_mut("items"))
    {
        fill(steps, "step");
    }
    if let Some(handoff) = list
        .first_mut()
        .filter(|_| name == "state.canSleep")
        .and_then(|tab| tab.get_mut("handoff"))
    {
        handoff["effortSupported"] = false.into();
    }
    if name == "mention-catalog.machineOptions" {
        let machines = list[0].as_array_mut().unwrap().iter_mut();
        machines
            .filter_map(|machine| machine.get_mut("health"))
            .for_each(|health| fill(health, "health"));
    }
}

/// Fills in the items a test wrote in part, wherever they stand, and takes out what no item has.
fn fill_items(value: &mut Value) {
    match value {
        Value::Array(entries) => entries.iter_mut().for_each(fill_items),
        Value::Object(fields) => {
            match fields.get("kind").and_then(Value::as_str) {
                Some("permission") => {
                    fields
                        .get_mut("request")
                        .into_iter()
                        .for_each(|request| fill(request, "request"));
                }
                Some("changes") => {
                    fields
                        .get_mut("files")
                        .into_iter()
                        .for_each(|files| fill(files, "file"));
                }
                // Some tests tag tools with their turn to follow them; the window never does.
                Some("tool") => {
                    fields.remove("turnId");
                }
                _ => {}
            }
            if fields.get("type").and_then(Value::as_str) == Some("turn.completed") {
                let turn = fields.get("turnId").cloned().unwrap_or("".into());
                fields
                    .get_mut("result")
                    .and_then(Value::as_object_mut)
                    .into_iter()
                    .for_each(|result| {
                        result.entry("turnId").or_insert(turn.clone());
                        result.entry("filesChanged").or_insert(json!([]));
                    });
            }
            fields.values_mut().for_each(fill_items);
        }
        _ => {}
    }
}

/// Without what is null: on the wire and in a save, that and nothing are the same to every reader.
fn without_nulls(value: &Value) -> Value {
    match value {
        Value::Array(entries) => entries.iter().map(without_nulls).collect(),
        Value::Object(fields) => {
            let kept = fields.iter().filter(|(_, value)| !value.is_null());
            Value::Object(
                kept.map(|(key, value)| (key.clone(), without_nulls(value)))
                    .collect(),
            )
        }
        _ => value.clone(),
    }
}

/// V8 raises to a power with the last bit its own way.
fn rounded(value: &Value) -> Value {
    match value {
        Value::Object(fields) => Value::Object(
            fields
                .iter()
                .map(|(key, value)| (key.clone(), rounded(value)))
                .collect(),
        ),
        _ => value.as_f64().map_or_else(
            || value.clone(),
            |number| json!((number * 1e12).round() / 1e12),
        ),
    }
}

/// Of a state worked out for the whole window, only what `ask` answers is compared.
fn asked_of(name: &str, call: &Value, mut should: Value, answer: &Value) -> Value {
    if name.starts_with("ui/") {
        return rounded(&should);
    }
    if matches!(
        name,
        "tabs-derived.deriveTabsSnapshot" | "timeline.getTimelineMeta"
    ) {
        let fields = should.as_object_mut().unwrap();
        fields.retain(|key, _| answer.get(key).is_some());
        // With a state before this one, its sidebar tabs are the older ones while nothing the sidebar shows changed.
        if name.starts_with("tabs") && !call[0].is_null() {
            fields.remove("sidebarTabs");
        }
    }
    should
}

/// `None` for a function that isn't asked here.
#[rustfmt::skip]
fn ask(name: &str, a: Args) -> Option<Value> {
    Some(match name {
        "agents.turnAgentSummary" => out(agents::turn_agent_summary(&a.rows(0))),
        "attention.attentionLine" => {
            let tab = a.get(0);
            out(attention::attention_line(&tab, if a.list.len() > 1 { a.get(1) } else { attention::attention_of(&tab) }))
        },
        "attention.attentionOf" => out(attention::attention_of(&a.get(0))),
        "attention.attentionQueue" => out(attention::attention_queue(&a.get::<Vec<_>>(0))),
        "attention.markJump" => out(attention::mark_jump(&a.get::<Vec<_>>(0), &a.get(1))),
        "attention.nextAttention" => out(attention::next_attention(&a.get::<Vec<_>>(0), a.maybe(1).as_deref(), a.get::<Option<_>>(2).as_ref(), a.get(3))),
        "attention.notificationExcerpt" => match a.get::<Option<usize>>(1) {
            Some(limit) => out(attention::excerpt(&a.text(0), limit)),
            None => out(attention::notification_excerpt(&a.text(0))),
        },
        "attention.openApprovals" => out(attention::open_approvals(&a.get::<Vec<_>>(0))),
        "attention.windowTitle" => out(attention::window_title(&a.get::<Vec<_>>(0), a.get::<Option<_>>(1).as_ref())),
        "chat-files.chatFiles" => out(chat_files::chat_files(&a.timeline(0))),
        "chat-sort.filtering" => out(chat_sort::filtering(&a.get(0))),
        "chat-sort.holdGroups" => out(chat_sort::hold_groups(&a.get::<Vec<_>>(0), &a.get(1))),
        "chat-sort.holdOrder" => out(chat_sort::hold_order(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1))),
        "chat-sort.listedOrder" => out(chat_sort::listed_order(&a.get::<Vec<_>>(0))),
        "chat-sort.moveProject" => out(chat_sort::move_project(&a.get::<Vec<_>>(0), &a.text(1), &a.text(2), a.get(3))),
        "chat-sort.projectOrder" => out(chat_sort::project_order(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1), &a.get::<Vec<_>>(2))),
        "chat-sort.restoredFilter" => out(chat_sort::restored_filter(a.get::<Option<_>>(0).as_ref())),
        "closed-tabs.batchLabel" => out(closed_tabs::batch_label(&a.get(0))),
        "closed-tabs.closedTab" => out(closed_tabs::closed_tab(&a.get(0), a.get(1), a.get::<Option<_>>(2).as_ref(), a.get(3))),
        "closed-tabs.groupIndexOf" => out(closed_tabs::group_index_of(&a.get::<Vec<_>>(0), &a.text(1))),
        "closed-tabs.removedBatch" => out(closed_tabs::removed_batch(a.get(0), a.get(1))),
        "closed-tabs.reopenedTab" => out(closed_tabs::reopened_tab(&a.get(0), a.get(1))),
        "composer-attachments.errorText" => out(composer_attachments::error_text(&a.text(0))),
        "composer-attachments.planAdoption" => out(composer_attachments::plan_adoption(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1))),
        "composer-extras.compact" => out(composer_extras::compact(a.get(0))),
        "diff.parsePatch" => out(diff::parse_patch(&a.text(0))),
        "diff.patchHasPositions" => out(diff::patch_has_positions(&a.text(0))),
        "diff.patchNote" => out(diff::patch_note(&a.text(0))),
        "document-links.documentLabel" => out(document_links::document_label(&a.text(0), a.maybe(1).as_deref())),
        "document-links.documentLink" => out(document_links::document_link(&a.text(0))),
        "document-links.passageQuote" => out(document_links::passage_quote(&a.text(0), &a.text(1), a.get(2))),
        "document-links.regionFileName" => out(document_links::region_file_name(&a.text(0), a.get(1))),
        "document-links.regionQuote" => out(document_links::region_quote(&a.text(0), a.get(1))),
        "document-links.repairText" => out(document_links::repair_text(&a.text(0))),
        "document-links.stepZoom" => out(document_links::step_zoom(a.get(0), a.get::<f64>(1) > 0.0)),
        "document-links.remotePath" => out(document_links::remote_path(&a.text(0), a.maybe(1).as_deref())),
        "document-links.withoutPage" => out(document_links::without_page(&a.text(0))),
        "find.foundMessage" => out(find::found_message(&a.timeline(0), &a.get(1))),
        "find.freshQuery" => out(find::fresh_query(a.get(0), &a.text(1), &a.text(2), &a.text(3))),
        "find.markdownSearchText" => out(find::markdown_search_text(&a.text(0))),
        "find.matchLabel" => out(find::match_label(a.index(0), a.get(1))),
        "find.patchSearchText" => out(find::patch_search_text(&a.text(0))),
        "held-prompts.editUnsent" => out(held_prompts::edit_unsent(&a.get(0), &a.text(1))),
        "held-prompts.handBackHeld" => out(held_prompts::hand_back_held(&a.get(0), a.get(1))),
        "held-prompts.holdPrompt" => out(held_prompts::hold_prompt(&a.get(0), &a.text(1), a.get(2), a.get(3))),
        "held-prompts.letEditGo" => out(held_prompts::let_edit_go(&a.get(0), &a.text(1), a.get(2), a.get(3))),
        "held-prompts.mustHold" => out(held_prompts::must_hold(&a.get(0))),
        "held-prompts.withUnsent" => out(held_prompts::with_unsent(a.get(0), &a.get(1))),
        "items.formatAttachmentBytes" => out(item_words::format_attachment_bytes(a.get(0))),
        "items.formatDuration" => out(item_words::format_duration(a.get(0))),
        "mention-catalog.machineOptions" => out(mention_catalog::machine_options(&a.get::<Vec<_>>(0))),
        "mention-catalog.matchMachines" => out(mention_catalog::match_machines(&a.get::<Vec<_>>(0), &a.text(1))),
        "mention-catalog.matchModels" => out(mention_catalog::match_models(&a.get::<Vec<_>>(0), &a.text(1))),
        "merge-graph.mergeCopy" => out(merge_graph::merge_copy(&a.get(0))),
        "merge-graph.mergePaths" => out(merge_graph::merge_paths(&a.get::<Vec<_>>(0), a.get(1))),
        "merge-graph.mergeRows" => {
            let rows = merge_graph::merge_rows(&a.get(0), a.get(1)).into_iter();
            let row = |row: merge_graph::MergeRow| {
                let mut value = out(&row);
                value["rail"] = u8::from(row.on_base()).into();
                value
            };
            rows.map(row).collect()
        }
        "merge-graph.resolvePrompt" => out(merge_graph::resolve_prompt(&a.get(0))),
        "model-list.draftAgent" => out(model_list::draft_agent(a.get::<Option<_>>(0).as_ref(), a.get::<Option<_>>(1).as_ref(), a.get::<Option<Vec<_>>>(2).as_deref(), &a.get::<Vec<_>>(3), &a.text(4))),
        "model-list.effortLevels" => out(model_list::effort_levels(&a.get(0), a.get::<Option<_>>(1).as_ref())),
        "model-list.fastModeEnabled" => out(model_list::fast_mode_enabled(a.get(0), a.get::<Option<_>>(1).as_ref())),
        "model-list.findModel" => out(model_list::find_model(&a.get(0), a.maybe(1).as_deref())),
        "model-list.fitEffort" => out(model_list::fit_effort(a.get::<Option<_>>(0).as_ref(), a.get::<Option<Vec<_>>>(1).as_deref(), a.maybe(2).as_deref())),
        "model-list.mixesProviders" => out(model_list::mixes_providers(&a.get(0))),
        "model-list.omitModels" => out(model_list::omit_models(a.get(0), &a.get::<Vec<_>>(1))),
        "model-list.organizeModels" => out(model_list::organize_models(&a.get::<Vec<_>>(0))),
        "model-list.resolveDraftModel" => out(model_list::resolve_draft_model(a.maybe(0).as_deref(), a.maybe(1).as_deref(), a.get::<Option<Vec<_>>>(2).as_deref())),
        "model-picker.catalog" => out(model_picker::catalog(a.get(0), &a.get::<Vec<_>>(1), &a.get::<Vec<_>>(2))),
        "model-picker.modelFacts" => out(model_picker::model_facts(&a.field(0, "agent"), &a.field(0, "model"))),
        "model-picker.recentModels" => out(model_picker::recent_models(&a.get::<Vec<_>>(0), &a.text(1), &a.get::<Vec<_>>(2), a.get(3))),
        "model-picker.searchModels" => out(model_picker::search_models(&a.get::<Vec<_>>(0), &a.text(1), &a.get::<Vec<_>>(2))),
        "palette-rank.hitHint" => out(palette_rank::hit_hint(&a.text(0), &a.text(1))),
        "palette-rank.termScore" => out(palette_rank::term_score(&a.text(0), &a.text(1))),
        "pane-widths.clampWidth" => out(pane_widths::clamp_width(a.get(0), a.get(1), a.get(2))),
        "pane-widths.documentPanelDefault" => out(pane_widths::document_panel_default(a.get(0))),
        "pane-widths.paneLayout" => out(pane_widths::pane_layout(&a.get(0))),
        "pane-widths.restoredWidth" => out(pane_widths::restored_width(&a.get(0), a.get(1), a.get(2))),
        "plan-limits.agentLimit" => out(plan_limits::agent_limit(&a.get::<Vec<_>>(0))),
        "plan-limits.modelLimit" => out(plan_limits::model_limit(&a.get::<Vec<_>>(0), &a.text(1))),
        "prompt-history.promptHistory" => out(prompt_history::prompt_history(&a.get(0))),
        "prompt-history.withEarlier" => out(prompt_history::with_earlier(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1))),
        "recent-projects.newChatOrder" => out(recent_projects::new_chat_order(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1))),
        "recent-projects.nextInOrder" => out(recent_projects::next_in_order(&a.get::<Vec<_>>(0), &a.text(1))),
        "recent-projects.recentProjects" => out(recent_projects::recent_projects(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1), &a.get::<Vec<_>>(2), a.maybe(3).as_deref())),
        "return-line.whereItStopped" => out(return_line::where_it_stopped(&a.get(0), a.get::<Option<_>>(1).as_ref())),
        "return-line.worthSaying" => out(return_line::worth_saying(&a.get(0), &a.get(1))),
        "settings-patch.mergeSettingsPatch" => out(settings_patch::merge_settings_patch(&a.get(0), &a.get(1))),
        "settings-patch.patchDelta" => out(settings_patch::patch_delta(&a.get(0), &a.get(1))),
        "shared/chat-modes.defaultChatMode" => out(shared::chat_modes::default_chat_mode(a.list[0].is_string().then(|| a.get(0)).as_ref())),
        "shared/chat-modes.modeDetail" => out(shared::chat_modes::mode_detail(&a.get(0), a.get::<Option<_>>(1).as_ref(), a.get(2))),
        "shared/chat-modes.modeHint" => out(shared::chat_modes::mode_hint(&a.get(0), a.get::<Option<_>>(1).as_ref(), a.get(2))),
        "shared/chat-modes.modeHolds" => out(shared::chat_modes::mode_holds(&a.get(0), a.get::<Option<_>>(1).as_ref(), a.get(2))),
        "shared/chat-modes.modeLabel" => out(shared::chat_modes::mode_label(&a.get(0), a.get::<Option<_>>(1).as_ref(), a.get(2))),
        "shared/chat-modes.modeNote" => out(shared::chat_modes::mode_note(a.get::<Option<Vec<_>>>(0).as_deref(), a.get::<Option<_>>(1).as_ref(), a.get(2))),
        "shared/chat-modes.modeOptions" => out(shared::chat_modes::mode_options(a.get::<Option<Vec<_>>>(0).as_deref(), a.get::<Option<_>>(1).as_ref(), a.get(2))),
        "shared/chat-modes.parseChatMode" => out(shared::chat_modes::parse_chat_mode(&a.text(0))),
        "shared/checklists.checklistProgress" => out(shared::checklists::checklist_progress(a.get::<Option<_>>(0).as_ref())),
        "shared/checklists.exportChecklistMarkdown" => out(shared::checklists::export_checklist_markdown(&a.get(0))),
        "shared/checklists.handoffChecklistPrompt" => out(shared::checklists::handoff_checklist_prompt(&a.get(0))),
        "shared/checklists.isChecklistTool" => out(shared::checklists::is_checklist_tool(&a.text(0))),
        "shared/checklists.planChecklistPrompt" => out(shared::checklists::plan_checklist_prompt(&a.text(0), a.field(1, "hasMcp"))),
        "shared/checks.rememberableCheck" => out(shared::checks::rememberable_check(&a.get(0))),
        "shared/checks.testCounts" => out(shared::checks::test_counts(&a.text(0))),
        "shared/checks.testOutcome" => out(shared::checks::test_outcome(&a.text(0), a.get(1))),
        "shared/checks.unwrapShell" => out(shared::checks::unwrap_shell(&a.text(0))),
        "shared/clip.clipMiddle" => out(shared::clip::clip_middle(&a.text(0), a.get(1), a.get(2))),
        "shared/file-uris.fileUriPaths" => out(shared::file_uris::file_uri_paths(&a.text(0))),
        "shared/ipc.allowedMode" => out(shared::ipc::allowed_mode(a.get::<Option<Vec<_>>>(0).as_deref(), &a.get(1))),
        "shared/ipc.allowsMore" => out(shared::ipc::allows_more(&a.get(0), &a.get(1))),
        "shared/ipc.formatAccelerator" => out(shared::ipc::format_accelerator(&a.text(0), &a.text(1))),
        "shared/ipc.isPermissionMode" => out(shared::ipc::is_permission_mode(&a.get(0))),
        "shared/ipc.isSecureServerUrl" => out(shared::ipc::is_secure_server_url(&a.text(0))),
        "shared/ipc.normalizeHiddenModels" => out(shared::ipc::normalize_hidden_models(&a.get(0))),
        "shared/ipc.normalizePinnedModels" => out(shared::ipc::normalize_pinned_models(&a.get(0))),
        "shared/ipc.parseConnectLink" => out(shared::ipc::parse_connect_link(&a.text(0))),
        "shared/model-names.findNamedModel" => out(shared::model_names::find_named_model(&a.get::<Vec<_>>(0), &a.text(1))),
        "shared/model-names.shortModelName" => out(shared::model_names::short_model_name(&a.text(0))),
        "shared/passages.drawnPrompt" => out(shared::passages::drawn_prompt(&a.text(0), &a.get::<Vec<_>>(1))),
        "shared/passages.plainPrompt" => out(shared::passages::plain_prompt(&a.text(0), &a.get::<Vec<_>>(1))),
        "shared/passages.referencesAfterEdit" => out(shared::passages::references_after_edit(&a.text(0), &a.get::<Vec<_>>(1))),
        "shared/passages.shortPassage" => out(shared::passages::short_passage(&a.text(0), a.get::<Option<_>>(1).unwrap_or(36))),
        "shared/project-families.familyMemberOn" => out(shared::project_families::family_member_on(&a.get::<Vec<_>>(0), &a.get(1), &a.text(2), a.maybe(3).as_deref())),
        "shared/project-families.folderName" => out(shared::project_families::folder_name(&a.text(0))),
        "shared/project-families.projectFamilies" => out(shared::project_families::project_families(&a.get::<Vec<_>>(0))),
        "shared/project-families.sameRepo" => out(shared::project_families::same_repo(&a.get(0), &a.get(1))),
        "shared/put-away.archivedUnder" => out(shared::put_away::archived_under(&a.get::<Vec<_>>(0), &a.get(1))),
        "shared/put-away.withSubthreadsOf" => out(shared::put_away::with_subthreads_of(&a.get::<Vec<_>>(0), &a.text(1))),
        "shared/references.toReference" => out(shared::references::to_reference(&a.text(0), a.maybe(1).as_deref())),
        "shared/references.withQuotes" => out(shared::references::with_quotes(&a.text(0), &a.get::<Vec<_>>(1))),
        "shared/search-snippet.searchSnippet" => out(shared::search_snippet::search_snippet(&a.text(0), a.get(1), a.get(2))),
        "shared/sites.isSiteTool" => out(shared::sites::is_site_tool(&a.text(0))),
        "shared/sites.shownSite" => out(shared::sites::shown_site(&a.text(0))),
        "shared/title.promptTitle" => out(shared::title::prompt_title(&a.text(0), &a.get::<Vec<_>>(1), &a.get::<Vec<_>>(2))),
        "shared/title.titleFrom" => out(shared::title::title_from(&a.text(0))),
        "shared/visualizations.codexViz" => out(shared::visualizations::codex_viz(&a.text(0))),
        "shared/visualizations.htmlDocumentUrl" => out(shared::visualizations::html_document_url(&a.text(0))),
        "shared/visualizations.isVizTool" => out(shared::visualizations::is_viz_tool(&a.text(0))),
        "shared/visualizations.shownViz" => {
            shared::visualizations::shown_viz(&a.get(0), &a.text(1)).map_or(Value::Null, |viz| viz_json(&viz))
        }
        "shared/visualizations.vizCodexUrl" => out(shared::visualizations::viz_codex_url(&a.text(0))),
        "shared/visualizations.vizSnapshotUrl" => out(shared::visualizations::viz_snapshot_url(&a.text(0))),
        "shared/worktree-setup.copiedList" => out(shared::worktree_setup::copied_list(&a.get::<Vec<_>>(0))),
        "shared/worktree-setup.failureReason" => out(shared::worktree_setup::failure_reason(a.get::<Option<_>>(0).as_ref())),
        "shared/worktree-setup.orphanLosses" => out(shared::worktree_setup::orphan_losses(&a.get(0))),
        "sidebar-shelves.wakeLabel" => out(sidebar_shelves::wake_label(a.get(0), a.get(1))),
        "sidebar-shelves.wakeNote" => out(sidebar_shelves::wake_note(a.get(0), a.get(1))),
        "sites.addSiteQuestion" => out(binding::add_site_question(&a.get(0), &a.get(1))),
        "state.applyThreadCard" => out(state::apply_thread_card(&a.get(0), &a.get(1))),
        "state.blankDraft" => out(state::blank_draft(&a.get::<Vec<_>>(0), &a.text(1), &a.text(2))),
        "state.canSleep" => out(state::can_sleep(&a.get(0), a.get(1))),
        "state.coldTab" => out(state::cold_tab(&a.get(0), a.get::<Option<_>>(1).as_ref())),
        "state.connectionStatusText" => out(state::connection_status_text(&a.get(0))),
        "state.draftTab" => out(state::draft_tab(&a.text(0), &a.text(1))),
        "state.dropDuplicateDrafts" => out(state::drop_duplicate_drafts(&a.get::<Vec<_>>(0))),
        "state.emptyNewChatPage" => out(state::empty_new_chat_page(&a.get(0))),
        "state.enqueue" => out(tab::enqueue(&a.get::<Vec<_>>(0), a.get(1))),
        "state.formatAge" => out(if a.get(1) { state::format_age_ago(a.get(0)) } else { state::format_age(a.get(0)) }),
        "state.freshDraft" => out(state::fresh_draft(&a.get::<Vec<_>>(0), a.maybe(1).as_deref())),
        "state.groupTabs" => out(state::group_tabs(&a.get::<Vec<_>>(0))),
        "state.handoffBlocker" => out(state::handoff_blocker(&a.get(0))),
        "state.initialTimeline" => out(state::initial_timeline(&a.get(0))),
        "state.isBusy" => out(state::is_busy(&a.get(0))),
        "state.isHeld" => out(state::is_held(&a.get(0))),
        "state.onStartPage" => out(state::on_start_page(&a.get(0))),
        "state.placeComputerPrompts" => out(state::place_computer_prompts(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1), &a.get::<Vec<_>>(2), a.maybe(3).as_deref(), &a.get(4))),
        "state.renameThreadCard" => out(state::rename_thread_card(&a.get(0), &a.text(1), &a.text(2))),
        "state.replaceableDraft" => out(a.get::<Option<_>>(0).is_some_and(|tab| state::replaceable_draft(&tab))),
        "state.restoredCollapsed" => out(state::restored_collapsed(&a.get::<Vec<_>>(0), &a.get(1), a.maybe(2).as_deref())),
        "state.seedTimeline" => out(state::seed_timeline(&a.get::<Vec<_>>(0))),
        "state.selectionOutside" => out(state::selection_outside(&a.get::<Vec<_>>(0), &a.text(1), &a.get(2))),
        "state.shortenPath" => out(state::shorten_path(&a.text(0), &a.text(1))),
        "state.sleepTab" => out(state::sleep_tab(&a.get(0), a.get(1))),
        "state.sortChats" => out(state::sort_chats(&a.get::<Vec<_>>(0))),
        "state.sortProjects" => out(state::sort_projects(&a.get::<Vec<_>>(0))),
        "state.subthreadGroups" => out(state::subthread_groups(&a.get::<Vec<_>>(0))),
        "state.toPersisted" => out(state::to_persisted(&a.get::<Vec<_>>(0))),
        "state.visibleGroupTabs" => out(state::visible_group_tabs(&a.get::<Vec<_>>(0), &a.get(1))),
        "state.visibleTabs" => out(state::visible_tabs(&a.get::<Vec<_>>(0), &a.get(1))),
        "state.withSubthreads" => out(state::with_subthreads(&a.get::<Vec<_>>(0))),
        "state.worktreeBlocker" => out(state::worktree_blocker(a.get::<Option<_>>(0).as_ref())),
        "tab-sidebar.showsBranch" => out(tab_sidebar::shows_branch(&a.get(0), a.get::<Option<_>>(1).as_ref(), &a.get(2))),
        "thread-mentions.matchThreads" => out(thread_mentions::match_threads(&a.get::<Vec<_>>(0), &a.text(1), a.maybe(2).as_deref())),
        "thread-mentions.threadLabel" => out(thread_mentions::thread_label(&a.text(0), &a.get::<Vec<_>>(1))),
        "timeline-saves.onlyAgentProgress" => out(timeline_saves::only_agent_progress(&a.timeline(0), &a.timeline(1))),
        "timeline.addChanges" => out(timeline::add_changes(&a.get(0), &a.get(1))),
        "timeline.answeredSecrets" => out(timeline::answered_secrets(&a.get(0), a.maybe(1).as_deref(), a.field(2, "answer"), a.field::<Option<String>>(2, "error").as_deref())),
        "timeline.applyEvent" => out(timeline::apply_event(&a.get(0), &a.get(1))),
        "timeline.applyEvents" => out(timeline::apply_events(&a.get(0), &a.get::<Vec<_>>(1))),
        "timeline.codexQuestionReply" => timeline::codex_question_reply(&a.get(0), a.get::<Option<_>>(1).as_ref()).map_or(Value::Null, |reply| {
            json!({ "text": reply.text, "shown": reply.shown, "attachments": [] })
        }),
        "timeline.computerPromptTitle" => out(timeline::computer_prompt_title(&a.get(0))),
        "timeline.restoreTimeline" => out(timeline::restore_timeline(&a.get::<Vec<_>>(0))),
        "timeline.settleSetup" => out(timeline::settle_setup(&a.get(0), &a.text(1), &a.get(2))),
        "timeline.settleTimeline" => out(timeline::settle_timeline(&a.get(0), a.get(1))),
        "timeline.settleTurn" => out(timeline::settle_turn(&a.get(0), a.get(1))),
        "turn-result.lastResultLabel" => out(turn_result::last_result_label(&a.get(0))),
        "turn-result.testFact" => out(turn_result::test_fact(&a.get(0))),
        "turn-result.wantsTests" => out(turn_result::wants_tests(&a.get::<Vec<String>>(0))),
        "ui/start-line-draw.poseAt" => rounded(&out(motion::pose_at(a.get(0)))),
        "ui/start-line-draw.travel" => rounded(&out(motion::travel(a.get(0)))),
        "visualizations.turnVisualizations" => item_words::turn_visualizations(&a.rows(0)).iter().map(viz_json).collect(),
        "workflows.listWorkflows" => workflows::list_workflows(&a.timeline(0)).iter().map(|run| run.to_value()).collect(),
        "workflows.standing" => out(standing_name(workflows::Standing::of(&a.run(0)))),
        "workflows.workflowAgents" => workflows::workflow_agents(&a.run(0)).map(wired).collect(),
        "workflows.workflowGroups" => workflows::workflow_groups(&a.run(0)).iter().map(|group| {
            let (title, progress) = group.phase.clone().unzip();
            there(json!({ "title": title, "progress": progress, "agents": group.agents.iter().map(|agent| wired(*agent)).collect::<Vec<_>>() }))
        }).collect(),
        "workflows.workflowMarks" => {
            let marks = workflows::workflow_marks(&a.run(0));
            marks.iter().map(|(standing, weight)| json!({ "key": standing_name(*standing), "standing": standing_name(*standing), "weight": weight })).collect()
        }
        "workflows.workflowProgress" => out(workflows::workflow_progress(&a.run(0))),
        "workgroups.currentStep" => out(workgroups::current_step(&a.rows(0), &a.get(1))),
        "workgroups.entryAction" => out(workgroups::entry_action(&a.get(0))),
        "workgroups.groupTimeline" => out(rows_json(&workgroups::group_timeline(&a.timeline(0)))),
        "workgroups.shortPath" => out(workgroups::short_path(&a.text(0), &a.get(1))),
        "workgroups.thoughtHeadline" => out(workgroups::thought_headline(&a.text(0))),
        "workgroups.toolCommand" => out(workgroups::tool_command(&a.get(0))),
        "workgroups.toolDetail" => out(workgroups::tool_detail(&a.get(0), &a.get(1))),
        "agents.backgroundAgents" => agents(&klein_model::agents::background_agents(&a.turns(0), a.get(1))),
        "agents.listAgents" => agents(&klein_model::agents::list_agents(&a.turns(0))),
        "agents.dockSummary" => out(klein_model::agents::dock_summary(&agent_entries(&a.list[0]))),
        "agents.withoutWorkflowAgents" => agents(&klein_model::agents::without_workflow_agents(agent_entries(&a.list[0]))),
        "agents.sortAgents" => agents(&klein_model::agents::sort_agents(&agent_entries(&a.list[0]))),
        "composer-attachments.foldersElsewhere" => {
            let folders = a.list[0].as_array().unwrap();
            out(composer_attachments::folders_elsewhere(&folders.iter().map(|folder| read(&folder["name"])).collect::<Vec<_>>()))
        }
        "composer-extras.customCommandName" => {
            let mut known = item_words::BUILTINS.to_vec();
            known.retain(|own| a.list[1].as_array().unwrap().iter().any(|given| given["name"] == own.name));
            out(item_words::custom_command_name(&a.get(0), &known))
        },
        "mention-catalog.modelMentions" => out(mention_catalog::model_mentions(&a.get(0), &a.get(1))),
        "plan-limits.planWindows" => out(plan_limits::plan_windows(&a.get::<Vec<_>>(0))),
        "project-groups.groupOf" => out(project_groups::group_of(&a.text(0))),
        "shared/sites.siteResultLine" => out(shared::sites::site_result_line(&a.get(0))),
        "chat-sort.sortSidebarTabs" => ids(&chat_sort::sort_sidebar_tabs(&a.get::<Vec<_>>(0), &a.get(1))),
        "chat-walk.recentOrder" => {
            let visits = a.get(2);
            out(klein_model::chat_walk::recent_order(&a.get::<Vec<_>>(0), a.maybe(1).as_deref(), &visits, &a.get(3)))
        }
        "document-links.findMatches" => {
            let pages: Vec<Option<document_links::PageText>> = a.get(0);
            let found = document_links::find_in_pages(&pages, &a.text(1), document_links::MATCH_LIMIT).into_iter();
            let place = |page: usize, at: document_links::TextPlace| {
                let text = &pages[page - 1].as_ref().unwrap().items[at.item];
                json!({ "item": at.item, "offset": units_at(text, at.offset) })
            };
            found.map(|found| json!({ "page": found.page, "start": place(found.page, found.start), "end": place(found.page, found.end) })).collect()
        }
        "panel-files.filterPaths" => {
            let files: Vec<String> = a.get(0);
            out(files_tree::filter_paths(files.iter().map(String::as_str), &a.text(1), a.get(2)))
        }
        "panel-files.names" => {
            let mut names: Vec<String> = a.get(0);
            names.sort_by(|a, b| files_tree::compare_names(a, b));
            out(names)
        }
        "panel-surfaces.reducePanel" => {
            let mut panel = PanelState::default();
            let steps = a.list[0].as_array().unwrap().iter().map(|action| {
                panel = panel.reduce(&panel_action(action, &panel));
                out(&panel)
            });
            steps.collect()
        }
        "panel-surfaces.restorePanel" => out(PanelState::restore(&a.list[0])),
        "sidebar-shelves.familyShelf" => {
            let (sorted, shelves) = (a.get::<Tabs>(0), shelves_by_id(&a.list[1]));
            let families = families(&sorted);
            let shelf = |members: &Tabs| sidebar_shelves::family_shelf(&members[0], members, &shelves);
            families.iter().map(|members| (members[0].id.clone(), json!(format!("{:?}", shelf(members))))).collect::<Map<_, _>>().into()
        }
        "sidebar-shelves.shelfOf" => {
            let (tabs, chats, snoozed) = (a.get::<Tabs>(0), a.get::<Chats>(1), a.get::<sidebar_shelves::Snoozed>(2));
            let shelf = |tab: &tab::Tab| {
                let chat = tab.chat_id.as_ref().unwrap();
                sidebar_shelves::shelf_of(tab, chats.get(chat), snoozed.get(chat), time::now())
            };
            tabs.iter().map(|tab| (tab.id.clone(), json!(format!("{:?}", shelf(tab))))).collect::<Map<_, _>>().into()
        }
        "ui/greeting.greeting" => out(klein_model::greeting::greeting(&time::local(a.get(0)))),
        "ui/list/inbox.holdSections" => {
            let tabs: Tabs = a.get(0);
            sections_json(&inbox::hold_sections(&sections(&a.list[1], &tabs), &sections(&a.list[2], &tabs), a.get(3)))
        }
        "ui/list/inbox.inboxSections" => {
            let (sorted, shelves, chats) = (a.get::<Tabs>(0), shelves_by_id(&a.list[1]), a.get::<Chats>(2));
            let families = families(&sorted);
            let on = |shelf| {
                let rows = families.iter().map(|members| &members[0]);
                rows.filter(|tab| shelves[&tab.id] == shelf).cloned().collect()
            };
            let at = |tab: &tab::Tab| chats.get(tab.chat_id.as_ref().unwrap()).map_or(0.0, |chat| chat.updated_at);
            let found = inbox::inbox_sections(on, at, |tab| family_of(tab, &families), a.maybe(3).as_deref());
            json!({
                "needs": ids(&found.needs), "done": ids(&found.done), "working": ids(&found.working), "pinned": ids(&found.pinned), "read": ids(&found.read),
            })
        }
        "ui/list/inbox.nextUp" => {
            let tabs: Tabs = a.get(0);
            let families = families(&tabs);
            let next = inbox::next_up(&sections(&a.list[1], &tabs), |tab| family_of(tab, &families), a.maybe(2).as_deref());
            out(next.map(|tab| tab.id.clone()))
        }
        "until-time.untilTime" => out(time::until_time(a.get(0), a.get(1))),
        "attention.awaitingAnswer" => out(attention::awaiting_approval(&a.get(0))),
        "attention.interrupts" => {
            let at = &a.list[1];
            out(attention::interrupts(&a.get(0), at["finished"] == true, at["watched"] == true))
        }
        "chat-sort.arrangeTabs" => {
            let (active, order) = (a.field::<Option<String>>(2, "activeTabId"), a.field::<Vec<String>>(2, "order"));
            let (chats, pinned) = (a.field::<Chats>(2, "chats"), a.field(2, "pinnedProjects"));
            let context = Arrangement {
                active_tab_id: active.as_deref(), chats: &chats, order: &order, pinned_projects: &pinned,
            };
            out(chat_sort::arrange_tabs(&a.get::<Vec<_>>(0), &a.get(1), context))
        }
        "closed-tabs.pushClosed" => stack(&a, |stack| closed_tabs::push_closed(stack, a.get(1), if a.list.len() > 2 { a.get(2) } else { closed_tabs::MAX_CLOSED })),
        "closed-tabs.forgetChats" => stack(&a, |stack| closed_tabs::forget_chats(stack, &a.get(1))),
        "closed-tabs.projectRestored" => stack(&a, |stack| closed_tabs::project_restored(stack, &a.text(1))),
        "closed-tabs.takeBatch" => {
            let mut stack = a.get(0);
            let batch = closed_tabs::take_batch(&mut stack, &a.text(1));
            json!({ "batch": batch.map(out), "stack": out(stack) })
        }
        "closed-tabs.takeChat" => {
            let mut stack = a.get(0);
            let taken = closed_tabs::take_chat(&mut stack, &a.text(1));
            let (tab, batch) = taken.unzip();
            json!({ "tab": tab.map(out), "batch": batch.map(out), "stack": out(stack) })
        }
        "closed-tabs.placeReopened" => {
            let entries = a.list[1].as_array().unwrap();
            let reopened: Vec<_> = entries.iter().map(|entry| (read(&entry["tab"]), read(&entry["groupIndex"]))).collect();
            out(closed_tabs::place_reopened(&a.get::<Vec<_>>(0), &reopened, &a.get(2)))
        }
        "closed-tabs.planReopen" => {
            let (open, chats) = (a.field::<Vec<_>>(1, "open"), a.field::<Option<Vec<_>>>(1, "chats"));
            let removed = &a.list[1]["removed"];
            let back: Option<_> = read(&removed["back"]);
            let removed = removed["id"].as_str().map(|id| (id, back.as_ref()));
            let plan = closed_tabs::ReopenPlan { open: &open, chats: chats.as_deref(), removed, now: klein_model::time::now() };
            let entries = closed_tabs::plan_reopen(&a.get::<Vec<_>>(0), &plan);
            entries.into_iter().map(|(entry, tab)| json!({ "entry": out(entry), "tab": out(tab) })).collect()
        }
        "closed-tabs.reopenable" => {
            let (tabs, projects) = (a.field::<Vec<_>>(2, "tabs"), a.field::<Vec<_>>(2, "projects"));
            let ids: Vec<String> = a.field(2, "connectionIds");
            let world = closed_tabs::ReopenWorld { tabs: &tabs, projects: &projects, connection_ids: &ids };
            out(closed_tabs::reopenable(&a.get(0), &a.get(1), &world))
        }
        "composer-attachments.folderText" => {
            let (path, inside) = (a.field::<String>(0, "path"), a.field(0, "inside"));
            let (text, mention) = composer_attachments::folder_text(&path, inside);
            there(json!({ "text": text, "mention": mention }))
        }
        "composer-attachments.partitionDuplicates" => {
            let (fresh, duplicates) = composer_attachments::partition_duplicates(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1));
            json!({ "fresh": fresh, "duplicates": duplicates })
        }
        "document-links.pdfMentions" => {
            let text = a.text(0);
            let mentions = document_links::pdf_mentions(&text).into_iter();
            mentions.map(|found| json!({ "start": units_at(&text, found.start), "end": units_at(&text, found.end), "path": found.path })).collect()
        }
        "document-links.regionBetween" => {
            let corner = |at: usize| (a.field(at, "x"), a.field(at, "y"));
            out(document_links::region_between(corner(0), corner(1)))
        }
        "find.findMatches" => {
            let segments: Vec<Arc<FindSegment>> = a.get(0);
            let matches = find::find_matches(&segments, &a.text(1)).into_iter();
            matches.map(|found| json!({ "segment": found.segment, "start": units_at(&segments[found.segment].text, found.start), "occurrence": found.occurrence })).collect()
        }
        "find.findSegments" => out(find::find_segments(&a.turns(0), &a.get(1)).to_vec()),
        "find.locateInChunks" => {
            let chunks: Vec<find::TextChunk> = a.get(0);
            let found = find::locate_in_chunks(&chunks, &a.text(1)).into_iter();
            let units = |chunk: usize, at| units_at(&chunks[chunk].text, at);
            found.map(|found| json!({
                "startChunk": found.start_chunk, "startOffset": units(found.start_chunk, found.start_offset),
                "endChunk": found.end_chunk, "endOffset": units(found.end_chunk, found.end_offset), "at": found.at,
            })).collect()
        }
        "find.matchFrom" => {
            let origin = if a.list[2].is_object() { FindOrigin::Place(a.get(2)) } else { FindOrigin::End };
            index(find::match_from(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1), &origin))
        }
        "find.pickOnScreen" => index(find::pick_on_screen(&a.get::<Vec<_>>(0), &a.get(1), a.get(2))),
        "find.placeIndex" => index(find::place_index(a.get::<Option<_>>(0).as_ref(), &a.get::<Vec<_>>(1), &a.get(2))),
        "find.stepMatch" => index(find::step_match(a.index(0), a.get(1), a.get(2))),
        "model-list.fitModelSettings" => {
            let (effort, fast) = (a.field::<Option<_>>(0, "effort"), a.field(0, "fastMode"));
            let (effort, fast) = model_list::fit_model_settings(effort.as_ref(), fast, a.get::<Option<Vec<_>>>(1).as_deref(), a.maybe(2).as_deref());
            json!({ "effort": effort, "fastMode": fast })
        }
        "model-list.modelName" => out(model_list::model_name(&a.get(0))),
        "model-list.reportedEfforts" => {
            let lists: Vec<Option<Vec<klein_wire::ModelInfo>>> = a.get(0);
            out(model_list::reported_efforts(lists.iter().flatten().map(Vec::as_slice), &a.get::<Vec<_>>(1)))
        }
        "model-picker.usualModels" => {
            let (agent, id) = (a.field::<Option<_>>(3, "agent"), a.field::<Option<String>>(3, "id"));
            let current = agent.as_ref().zip(id.as_deref());
            out(model_picker::usual_models(&a.get::<Vec<_>>(0), &a.get::<Vec<_>>(1), &a.get::<Vec<_>>(2), current))
        }
        "palette-rank.paletteScore" => out(palette_rank::palette_score(&a.text(0), &PaletteRow(a.list[1].clone()))),
        "palette-rank.rankPalette" => {
            let rows = a.list[0].as_array().unwrap().iter().cloned().map(PaletteRow).collect();
            let sections = palette_rank::rank_palette(rows, &a.text(1)).into_iter();
            let section = |section: palette_rank::PaletteSection<PaletteRow>| {
                json!({ "group": section.group, "items": section.items.into_iter().map(|row| row.0).collect::<Vec<_>>(), "more": section.more })
            };
            sections.map(section).collect()
        }
        "pane-widths.keyedWidth" => out(pane_widths::keyed_width(&a.text(0), a.get(1), a.field(2, "edge"), &a.get(2))),
        "pane-widths.resizeCursor" => pane_widths::resize_cursor(a.field(0, "edge"), &a.get(0), &a.text(1)).as_str().into(),
        "prompt-history.recallStep" => {
            let direction = if a.text(2) == "older" { Recall::Older } else { Recall::Newer };
            let step = prompt_history::recall_step(&a.get::<Vec<_>>(0), a.get(1), direction);
            step.map_or(Value::Null, |(at, text)| json!({ "at": at, "text": text }))
        }
        "settings-patch.changedFields" => out(settings_patch::changed_fields(&a.get(0), &a.get(1))),
        "shared/mentions.findMentions" => {
            let text = a.text(0);
            let found = shared::mentions::find_mentions(&text, &a.get::<Vec<_>>(1)).into_iter();
            found.map(|found| range(&text, found.start, found.end, &a.list[1][found.reference])).collect()
        }
        "shared/mentions.mentionsIn" => {
            let found = shared::mentions::mentions_in(&a.text(0), &a.get::<Vec<_>>(1)).into_iter();
            found.map(|at| a.list[1][at].clone()).collect()
        }
        "shared/passages.findPassages" => {
            let text = a.text(0);
            let found = shared::passages::find_passages(&text, &a.get::<Vec<_>>(1)).into_iter();
            found.map(|found| range(&text, found.start, found.end, &a.list[1][found.reference])).collect()
        }
        "shared/passages.outsidePassages" => {
            // No text comes with these places; they are only compared with each other.
            let span = |value: &Value| Span { start: read(&value["start"]), end: read(&value["end"]) };
            let ranges: Vec<Span> = a.list[0].as_array().unwrap().iter().map(span).collect();
            out(shared::passages::outside_passages(&ranges, span(&a.list[1]), span(&a.list[2])))
        }
        "shared/passages.passageParts" => {
            // The parts are places in the label.
            let passage: klein_wire::PassageReference = a.get(0);
            let (close, arrow) = shared::passages::passage_parts(&passage);
            let units = |at| units_at(&passage.label, at);
            json!({ "close": units(close), "arrow": arrow.map(units) })
        }
        "shared/passages.passageRemains" => {
            let (before, after) = (a.text(0), a.text(1));
            let marked = a.list[2].as_array().unwrap();
            let references: Vec<klein_wire::Reference> = marked.iter().map(|range| read(&range["reference"])).collect();
            let ranges = shared::passages::find_passages(&before, &references);
            let left = shared::passages::passage_remains(&before, &after, &ranges, &references);
            left.map_or(Value::Null, |left| json!({ "start": units_at(&after, left.start), "end": units_at(&after, left.end) }))
        }
        "shared/passages.passageReference" => out(shared::passages::passage_reference(&a.text(0), a.maybe(1).as_deref(), &a.get::<Vec<_>>(2))),
        "shared/put-away.isSnoozeFor" => out(a.list[0].as_str().is_some_and(|value| shared::put_away::snooze_choice(value).is_some())),
        "shared/clip.splitMiddle" => out(shared::clip::split_middle(&a.text(0), a.get(1), a.get(2))),
        "shared/model-names.namedAgent" => out(shared::model_names::named_agent(&a.text(0))),
        "shared/references.isReference" => out(shared::references::is_reference(&a.list[0])),
        "shared/visualizations.fromBase64Url" => out(js::from_base64_url(&a.text(0))),
        "shared/worktree-setup.setupMessage" => {
            let phase = match a.list[1]["state"].as_str() {
                Some("running") => SetupPhase::Running,
                Some("ended") => SetupPhase::Ended(a.field(1, "end")),
                Some("unknown") => SetupPhase::Unknown,
                _ => SetupPhase::None,
            };
            let (level, message) = shared::worktree_setup::setup_message(&a.get(0), &phase);
            json!({ "level": level, "message": message })
        }
        "shortcuts.tabShortcut" => match shortcuts::tab_shortcut(&a.get(0)) {
            None => Value::Null,
            Some(TabShortcut::New) => json!({ "kind": "new" }),
            Some(TabShortcut::Nth(index)) => json!({ "kind": "nth", "index": index }),
            Some(TabShortcut::Last) => json!({ "kind": "last" }),
            Some(TabShortcut::Step(step)) => json!({ "kind": "step", "direction": step }),
        },
        "side-chat-place.clampPlace" => {
            let size = |at: usize| (a.field(at, "width"), a.field(at, "height"));
            out(klein_model::side_chat_place::clamp_place(a.get(0), size(1), size(2)))
        }
        "side-chat.sideTurns" => {
            let turns = item_words::side_turns(&a.timeline(0)).into_iter();
            turns.map(|turn| there(json!({ "question": turn.question().map(wired), "work": turn.work.iter().map(|item| item.to_value()).collect::<Vec<_>>(), "answer": turn.answer().map(wired) }))).collect()
        }
        "state.afterClose" => {
            let (survivors, select) = state::after_close(&a.get::<Vec<_>>(0), &a.get(1), a.maybe(2).as_deref(), &a.get(3), &a.get(4));
            there(json!({ "survivors": out(survivors), "select": select.map(out) }))
        }
        "state.applyToTab" => out(tab::apply_to_tab(&a.get(0), &a.get(1), a.get(2), a.get::<Option<_>>(3).as_ref())),
        "state.applyEventsToTab" => {
            let batch = a.list[1].as_array().unwrap();
            let batch: Vec<(klein_wire::AgentEvent, Option<_>)> = batch.iter().map(|entry| (read(&entry["event"]), read(&entry["input"]))).collect();
            let batch: Vec<tab::TabEvent> = batch.iter().map(|(event, input)| (event, input.as_ref())).collect();
            out(tab::apply_events_to_tab(&a.get(0), &batch, a.get(2)))
        }
        "state.applySessionEventBatch" => {
            let tabs: Vec<_> = a.get(0);
            out(tab::apply_session_events(&tabs, &a.get::<Vec<_>>(1), a.maybe(2).as_deref()).unwrap_or(tabs))
        }
        "state.bindFirstPrompt" => {
            let prompt = Timeline::read([&a.list[1]]);
            let notices: Vec<_> = a.timeline(2).iter().map(|item| (**item).clone()).collect();
            let (items, queue) = tab::bind_first_prompt(&a.get(0), prompt[0].user().unwrap(), &notices);
            json!({ "items": out(items), "queue": out(queue) })
        }
        "state.openFolderChats" => {
            let (tabs, active) = state::open_folder_chats(&a.get::<Vec<_>>(0), a.maybe(1).as_deref(), &a.get::<Vec<_>>(2), a.get::<Option<_>>(3).as_ref(), &a.get(4));
            there(json!({ "tabs": out(tabs), "activeId": active }))
        }
        "state.parseEffort" => {
            let effort = state::parse_effort(&a.text(0), &a.get::<Vec<_>>(1));
            effort.map_or(Value::Null, |effort| json!({ "effort": effort }))
        }
        "state.pinProjectTabs" => same(&a, state::pin_project_tabs(&a.get::<Vec<_>>(0), &a.text(1), &a.get(3))),
        "state.pinTab" => same(&a, state::pin_tab(&a.get::<Vec<_>>(0), &a.text(1), a.get(2))),
        "state.placeHostedChat" => same(&a, state::place_hosted_chat(&a.get::<Vec<_>>(0), &a.get(1), &a.get(2))),
        "state.readOnActivation" => same(&a, state::read_on_activation(&a.get(0), a.maybe(1).as_deref())),
        "state.regroupTabs" => same(&a, state::regroup_tabs(&a.get::<Vec<_>>(0))),
        "state.pickProvider" => same(&a, state::pick_provider(&a.get(0), &a.get(1), a.get::<Option<_>>(2).as_ref())),
        "state.insertTab" => out(state::insert_tab(&a.get::<Vec<_>>(0), a.get(1), a.maybe(2).as_deref(), &a.get(3))),
        "state.insertStartedChat" => out(state::insert_started_chat(&a.get::<Vec<_>>(0), a.get(1), &a.get(2))),
        "state.restoreTab" => {
            let (tab, dropped) = tab::restore_tab(&a.get(0), &a.get(1), a.get(2));
            json!({ "tab": out(tab), "dropped": out(dropped) })
        }
        "state.subthreadRows" => out(state::subthread_rows(&a.get::<Vec<_>>(0))),
        "state.familyCut" => out(state::family_cut::<Value>(&a.get::<Vec<_>>(0), a.get(1), &a.get(2))),
        "tabs-derived.deriveTabsSnapshot" => {
            let now = klein_model::tabs_derived::derive_tabs(None, &Arc::new(a.get(1)));
            json!({
                "tabs": out(&*now.tabs), "tabIdsKey": now.tab_ids.join("\n"), "sidebarTabs": out(&*now.sidebar_tabs),
                "threadAttention": now.thread_attention.iter().map(|(chat, why)| format!("{chat}:{why}")).collect::<Vec<_>>().join("\n"),
                "approvals": out(&*now.approvals), "anyAwaiting": now.any_awaiting, "petWaitingTabs": out(&*now.pet_waiting_tabs),
            })
        }
        "timeline.getTimelineMeta" => {
            let items = a.timeline(0);
            let meta = items.meta();
            json!({ "runningSubagents": meta.running_subagents, "hasSubagents": meta.has_subagents, "promptHistory": meta.prompt_history, "openPermissionIds": meta.open_permission_ids, "latestChangesId": meta.latest_changes_id })
        }
        "timeline.legacyOrigin" => {
            let origin = timeline::legacy_origin(&a.text(0), a.maybe(1).as_deref());
            origin.map_or(Value::Null, |(text, from)| json!({ "text": text, "from": out(from) }))
        }
        "timeline.resolvePermission" => {
            let update = timeline::PermissionUpdate {
                resolved: a.field(2, "resolved"), scope: a.field(2, "scope"), answers: a.field(2, "answers"),
                responding: a.field(2, "responding"), expired: a.field(2, "expired"),
            };
            out(timeline::resolve_permission(&a.get(0), &a.text(1), &update, a.get(3)))
        }
        "timeline.startedSetup" => {
            let started = timeline::SetupStarted { command: a.field(2, "command"), run_id: a.field(2, "runId"), error: a.field(2, "error") };
            out(timeline::started_setup(&a.get(0), &a.text(1), &started))
        }
        "timeline.pendingPermission" => timeline::pending_permission(&a.get(0)).map_or(Value::Null, wired),
        "timeline.setupNotice" => timeline::setup_notice(&a.get(0)).map_or(Value::Null, |item| item.to_value()),
        "tool-images.imageReadPath" => a.timeline_of(0)[0].tool().and_then(klein_model::agents::image_read_path).map_or(Value::Null, Value::from),
        "tool-images.turnImages" => {
            let images = klein_model::agents::turn_images(&a.rows(0)).into_iter();
            images.map(|image| json!({ "id": image.id, "path": image.path })).collect()
        }
        "turn-result.turnResult" => out(turn_result::turn_result(&a.rows(0))),
        "turn-result.blockResult" => {
            let user = a.timeline_of(2);
            out(turn_result::block_result(&a.rows(0), &a.turns(1), user.first()))
        }
        "turn-result.resultLabel" => out(turn_result::result_label(a.field(0, "files"), a.field(0, "tests"))),
        "last-result.lastResult" => out(last_result::last_result(&a.get(0))),
        "last-result.resultFact" => out(last_result::result_fact(&a.get(0))),
        "workgroups.drawsWork" => out(workgroups::draws_work(&row(&a.list[0]))),
        "workgroups.trailsReply" => out(workgroups::trails_reply(&row(&a.list[0]))),
        "workgroups.retryableNotice" => workgroups::retryable_notice(&a.rows(0)).map_or(Value::Null, row_json),
        "workgroups.keepGroups" => rows_json(&workgroups::keep_groups(&a.rows(0), a.rows(1))),
        "workgroups.splitTurns" => workgroups::split_turns(&a.rows(0), a.get(1)).iter().map(|turn| turn_json(turn)).collect(),
        "workgroups.summarizeGroup" => out(workgroups::summarize_group(&a.timeline(0), a.get(1), &a.get(2))),

        _ => return None,
    })
}

#[test]
fn answers_as_the_typescript_did() {
    replay(include_str!("data/recorded.jsonl"), 1_850);
}

/// The same for what those tests only reach through the pages, drawn at random by `tools/more-cases.mjs`.
#[test]
fn answers_as_the_typescript_does_to_more_cases() {
    match std::env::var("KLEIN_MORE_CASES") {
        Ok(file) => replay(&std::fs::read_to_string(file).unwrap(), 1),
        Err(_) => replay(include_str!("data/more-cases.jsonl"), 300),
    }
}

fn replay(calls: &str, least: usize) {
    // The projects that share folders are told to the whole process.
    static ONE: Mutex<()> = Mutex::new(());
    let _one = ONE.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    std::panic::set_hook(Box::new(|_| {}));
    let (mut asked, mut wrong) = (0, Vec::new());
    let mut unreadable: BTreeMap<String, usize> = BTreeMap::new();
    let mut skipped: BTreeMap<String, usize> = BTreeMap::new();
    for line in calls.lines() {
        let call: Value = serde_json::from_str(line).unwrap();
        let name = call["fn"].as_str().unwrap();
        time::pin_clock(call["now"].as_f64());
        time::pin_zone(Some(
            TimeZone::get(call["zone"].as_str().unwrap_or("UTC")).unwrap(),
        ));
        project_groups::set_grouped_projects(&read::<Vec<_>>(&call["projects"]));
        let mut args = plain(&call["args"]);
        let mut should = plain(&call["result"]);
        fill_args(name, args.as_array_mut().unwrap());
        fill_items(&mut args);
        fill_items(&mut should);
        let list = args.as_array().unwrap().clone();
        match catch_unwind(AssertUnwindSafe(|| ask(name, Args { list }))) {
            Ok(None) => *skipped.entry(name.to_owned()).or_default() += 1,
            Ok(Some(mut answer)) => {
                asked += 1;
                should = asked_of(name, &args, should, &answer);
                if let Some(fields) = answer
                    .as_object_mut()
                    .filter(|_| name.starts_with("tabs-derived"))
                {
                    fields.retain(|key, _| should.get(key).is_some());
                }
                let [is, should] =
                    [answer, should].map(|value| plain_ids(&without_nulls(&json!([args, value]))));
                if let Some(found) = difference(&is[1], &should[1], "") {
                    let given: String = args.to_string().chars().take(300).collect();
                    wrong.push(format!("{name}{found}\n    asked {given}"));
                }
            }
            Err(panic) => {
                let text = panic.downcast_ref::<String>().cloned().unwrap_or_default();
                if text.starts_with(UNREADABLE) {
                    *unreadable.entry(format!("{name} {text}")).or_default() += 1;
                } else {
                    wrong.push(format!("{name} panicked: {text}"));
                }
            }
        }
    }
    let _ = std::panic::take_hook();
    println!("{asked} asked\nnot asked: {skipped:?}");
    assert!(unreadable.is_empty(), "couldn't read: {unreadable:#?}");
    assert!(asked >= least, "only {asked} calls were asked");
    assert!(
        wrong.is_empty(),
        "{} of {asked} answers differ:\n{}",
        wrong.len(),
        wrong.join("\n")
    );
}
