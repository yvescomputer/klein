//! The chats of `tools/timeline-cases.mjs`, which the TypeScript played first, played again. Another file of them can be
//! named in `KLEIN_TIMELINE_CASES`.

mod common;

use common::{difference, plain_ids};
use klein_model::attention::{attention_line, attention_of, awaiting_approval};
use klein_model::items::{Item, SubagentItem, Timeline, TimelineItem, ToolItem, to_value};
use klein_model::shared::timeline_rows::compact_timeline;
use klein_model::state::to_persisted;
use klein_model::tab::{Tab, TabEvent, apply_events_to_tab};
use klein_model::time::pin_clock;
use klein_model::timeline::{
    PermissionUpdate, TurnEnd, add_changes, expire_permissions, reopen_turn, resolve_permission,
    restore_timeline, settle_timeline, settle_turn,
};
use klein_model::turn_result::{TurnResult, block_result, last_result_label, turn_result};
use klein_model::workflows::{
    list_workflows, shown_agent, workflow_groups, workflow_marks, workflow_progress,
    workflow_summary,
};
use klein_model::workgroups::{
    GroupSummary, PathBase, TimelineRow, current_step, edit_diffs, entry_action, extra_input,
    group_timeline, has_extra_input, split_turns, summarize_group, tool_detail,
};
use klein_wire::{AgentEvent, TranscriptMessage};
use serde::de::DeserializeOwned;
use serde_json::{Map, Value, json};
use std::sync::Arc;

fn read<T: DeserializeOwned>(value: &Value) -> T {
    serde_json::from_value(value.clone()).unwrap_or_else(|error| panic!("{error}: {value}"))
}

/// An object without the fields that aren't there, as JSON.stringify writes it.
fn object(fields: Value) -> Value {
    let Value::Object(fields) = fields else {
        return fields;
    };
    Value::Object(
        fields
            .into_iter()
            .filter(|(_, value)| !value.is_null())
            .collect::<Map<_, _>>(),
    )
}

fn rows(rows: &[TimelineRow]) -> Value {
    let row = |row: &TimelineRow| match row.group() {
        Some(group) => {
            let entries: Vec<&str> = group.entries.iter().map(|entry| entry.id()).collect();
            json!({ "id": group.id, "entries": entries })
        }
        None => {
            let repeats = Some(row.repeats()).filter(|repeats| *repeats > 1);
            object(json!({ "id": row.id(), "kind": row.kind(), "repeats": repeats }))
        }
    };
    rows.iter().map(row).collect()
}

fn result(result: &TurnResult) -> Value {
    let run = result.run.as_ref().map(|run| {
        object(json!({
            "outcome": run.outcome.as_str(), "counts": run.counts, "stale": run.stale, "itemId": run.item_id, "chain": run.chain,
        }))
    });
    object(json!({
        "files": result.files, "tests": result.tests.map(|tests| tests.as_str()), "run": run,
        "complete": result.complete, "edited": result.edited,
    }))
}

fn summary(summary: GroupSummary) -> Value {
    let GroupSummary { verb, rest, mono } = summary;
    object(json!({ "verb": verb, "rest": rest, "mono": mono }))
}

/// What is said about a run of many agents.
fn run(run: &SubagentItem) -> Value {
    let groups: Vec<Value> = workflow_groups(run)
        .iter()
        .map(|group| {
            let (title, progress) = group.phase.clone().unzip();
            let agents: Vec<&str> = group.agents.iter().map(|agent| &*agent.sub_id).collect();
            json!([title, progress, agents])
        })
        .collect();
    let marks: Vec<Value> = workflow_marks(run)
        .iter()
        .map(|(standing, weight)| json!([format!("{standing:?}").to_lowercase(), weight]))
        .collect();
    json!({
        "groups": groups, "marks": marks, "progress": workflow_progress(run), "summary": workflow_summary(run),
        "shown": shown_agent(run, None).map(|agent| &agent.sub_id),
    })
}

fn tools<'a>(items: &'a [Item], out: &mut Vec<&'a ToolItem>) {
    for item in items {
        match &**item {
            TimelineItem::Tool(tool) => out.push(tool),
            TimelineItem::Subagent(agent) => tools(&agent.items, out),
            _ => {}
        }
    }
}

fn look(tab: &Arc<Tab>) -> Value {
    let (items, base) = (&tab.items, PathBase::default());
    let meta = items.meta();
    let grouped = group_timeline(items);
    let turns = split_turns(&grouped, tab.running);
    let groups: Vec<Value> = grouped
        .iter()
        .filter_map(|row| row.group())
        .map(|group| {
            json!([false, true].map(|running| summary(summarize_group(
                &group.entries,
                running,
                &base
            ))))
        })
        .collect();
    let mut all_tools = Vec::new();
    tools(items, &mut all_tools);
    let tools: Vec<Value> = all_tools
        .iter()
        .map(|tool| {
            let extra = has_extra_input(tool);
            json!([
                entry_action(tool),
                tool_detail(tool, &base),
                extra,
                extra_input(tool),
                edit_diffs(&tool.input)
            ])
        })
        .collect();
    let turn = |turn: &Arc<klein_model::workgroups::TurnBlock>| {
        let earlier: Vec<_> = turn
            .earlier
            .iter()
            .map(|block| block.user.as_ref().map(|user| user.id()))
            .collect();
        object(json!({
            "user": turn.user.as_ref().map(|user| user.id()), "origin": turn.origin().map(|user| &user.id), "cutAt": turn.cut_at,
            "earlier": earlier, "work": rows(&turn.work), "late": turn.late, "tail": rows(&turn.tail), "running": turn.running,
        }))
    };
    let end = match meta.last_turn_end {
        TurnEnd::Done => "done",
        TurnEnd::Failed => "failed",
        TurnEnd::Stopped => "stopped",
    };
    let restorable: Vec<&str> = items
        .iter()
        .map(|item| item.id())
        .filter(|id| meta.restorable_user_ids.contains(*id))
        .collect();
    object(json!({
        "tab": to_value(&**tab),
        "compact": compact_timeline(items).to_values(),
        "meta": object(json!({
            "pending": meta.pending_permission.as_ref().map(|item| item.id()), "open": meta.open_permission_ids,
            "running": meta.running_subagents, "any": meta.has_subagents, "end": end, "prompts": meta.prompt_history,
            "changes": meta.latest_changes_id, "restorable": restorable,
        })),
        "rows": rows(&grouped),
        "turns": turns.iter().map(turn).collect::<Vec<_>>(),
        "groups": groups,
        "tools": tools,
        "runs": list_workflows(items).iter().filter_map(|item| item.subagent()).map(run).collect::<Vec<_>>(),
        "step": current_step(&grouped, &base),
        "result": result(&turn_result(&grouped)),
        "block": turns.last().map(|last| result(&block_result(&last.work, &last.earlier, last.user.as_ref()))),
        "label": last_result_label(items),
        "attention": attention_of(tab).map(|attention| attention.as_str()),
        "line": attention_line(tab, attention_of(tab)),
        "awaiting": awaiting_approval(tab),
        "persisted": to_persisted(std::slice::from_ref(tab)),
    }))
}

fn change(items: &Timeline, op: &str, args: &[Value]) -> Timeline {
    match op {
        "addChanges" => add_changes(items, &read(&args[0])),
        "resolvePermission" => {
            let update = &args[1];
            let field = |key: &str| update.get(key).cloned().unwrap_or(Value::Null);
            let update = PermissionUpdate {
                resolved: read(&field("resolved")),
                scope: read(&field("scope")),
                answers: read(&field("answers")),
                responding: read(&field("responding")),
                expired: read(&field("expired")),
            };
            resolve_permission(items, args[0].as_str().unwrap_or_default(), &update, false)
        }
        "restoreTimeline" => restore_timeline(&items.to_values()),
        "settleTimeline" => settle_timeline(items, read(&args[0])),
        "settleTurn" => settle_turn(items, read(&args[0])),
        "expirePermissions" => expire_permissions(items, read(&args[0])),
        "reopenTurn" => reopen_turn(items),
        _ => panic!("{op}"),
    }
}

#[test]
fn chats_come_out_as_the_typescript_has_them() {
    let other =
        std::env::var("KLEIN_TIMELINE_CASES").map(|file| std::fs::read_to_string(file).unwrap());
    let text = other
        .as_deref()
        .unwrap_or(include_str!("data/timeline-cases.json"));
    let cases: Vec<Value> = serde_json::from_str(text).unwrap();
    let mut wrong = Vec::new();
    for (number, case) in cases.iter().enumerate() {
        let mut tab: Arc<Tab> = Arc::new(read(&case["tab"]));
        for (at, step) in case["steps"].as_array().unwrap().iter().enumerate() {
            pin_clock(step["now"].as_f64());
            if let Some(op) = step["op"].as_str() {
                let items = change(&tab.items, op, step["args"].as_array().unwrap());
                tab = Arc::new(Tab {
                    items,
                    ..(*tab).clone()
                });
            } else if let Some(events) = step["events"].as_array() {
                let events: Vec<(AgentEvent, Option<TranscriptMessage>)> = events
                    .iter()
                    .map(|entry| (read(&entry["event"]), read(&entry["input"])))
                    .collect();
                let batch: Vec<TabEvent> = events
                    .iter()
                    .map(|(event, input)| (event, input.as_ref()))
                    .collect();
                tab = apply_events_to_tab(&tab, &batch, step["active"] == true);
            } else if let Some(found) =
                difference(&plain_ids(&look(&tab)), &plain_ids(&step["look"]), "")
            {
                wrong.push(format!("chat {number}, step {at}: {found}"));
                break;
            }
        }
    }
    assert!(
        wrong.is_empty(),
        "{} of {} chats differ:\n{}",
        wrong.len(),
        cases.len(),
        wrong.join("\n")
    );
}
