//! `agents.ts` and `tool-images.ts`: the subagents a chat started, and the images its turns looked at.

use indexmap::IndexMap;
use klein_wire::{RunStatus, TimelineItemSubagentAgentKind, ToolKind};
use std::sync::Arc;

use crate::items::*;
use crate::reveal;
use crate::shared::image_reads::image_input_path;
use crate::workflows::workflow_agents;
use crate::workgroups::{TimelineRow, TurnBlock, pluralize};

/// One subagent (or background shell, or workflow) the chat started, wherever it sits in the thread.
#[derive(Debug, Clone, PartialEq)]
pub struct AgentEntry {
    item: Item,
    /// The card it was started from, for one started by another agent.
    parent: Option<Item>,
    /// Reveal ids of the folds it sits behind, outermost first, to open before scrolling to it.
    pub chain: Vec<String>,
}

impl AgentEntry {
    /// The item itself; always a subagent.
    pub fn row(&self) -> &Item {
        &self.item
    }

    pub fn item(&self) -> &SubagentItem {
        self.item.subagent().expect("only subagents are collected")
    }

    pub fn parent(&self) -> Option<&SubagentItem> {
        self.parent.as_ref()?.subagent()
    }

    fn running(&self) -> bool {
        self.item().status == RunStatus::Running
    }
}

fn collect<'a>(
    items: impl Iterator<Item = &'a Item>,
    chain: &[String],
    parent: Option<&Item>,
    out: &mut Vec<AgentEntry>,
) {
    for item in items {
        let Some(agent) = item.subagent() else {
            continue;
        };
        out.push(AgentEntry {
            item: Arc::clone(item),
            parent: parent.cloned(),
            chain: chain.to_vec(),
        });
        let mut inside = chain.to_vec();
        inside.push(reveal::agent(&agent.id));
        collect(agent.items.iter(), &inside, Some(item), out);
    }
}

/// Every agent in the chat, in the order the thread draws them.
pub fn list_agents(turns: &[Arc<TurnBlock>]) -> Vec<AgentEntry> {
    let mut out = Vec::new();
    for turn in turns {
        let work: Vec<String> = turn
            .user
            .iter()
            .map(|user| reveal::turn(user.id()))
            .collect();
        collect(
            turn.work.iter().filter_map(TimelineRow::item),
            &work,
            None,
            &mut out,
        );
        collect(
            turn.tail.iter().filter_map(TimelineRow::item),
            &[],
            None,
            &mut out,
        );
    }
    out
}

/// The entries without the agents inside a workflow, which its own entry stands for.
pub fn without_workflow_agents(mut entries: Vec<AgentEntry>) -> Vec<AgentEntry> {
    entries.retain(|entry| {
        entry
            .parent()
            .is_none_or(|parent| parent.workflow.is_none())
    });
    entries
}

/// Running first (oldest on top, as they started), then the rest newest first.
pub fn sort_agents(entries: &[AgentEntry]) -> Vec<AgentEntry> {
    let (mut running, mut settled): (Vec<_>, Vec<_>) =
        entries.iter().cloned().partition(AgentEntry::running);
    let at = |entry: &AgentEntry| entry.item().ended_at.unwrap_or(entry.item().started_at);
    settled.sort_by(|a, b| at(b).total_cmp(&at(a)));
    running.extend(settled);
    running
}

/// Running agents and background shells that belong in the composer's dock: anything still running in turns whose work
/// is folded (all turns once the chat is idle, or earlier turns while a newer turn runs). A nested agent whose parent is
/// already running stays inside its parent's entry.
pub fn background_agents(turns: &[Arc<TurnBlock>], turn_running: bool) -> Vec<AgentEntry> {
    let scoped = if turn_running {
        &turns[..turns.len().saturating_sub(1)]
    } else {
        turns
    };
    let mut agents = list_agents(scoped);
    agents.retain(|entry| {
        entry.running()
            && entry
                .parent()
                .is_none_or(|parent| parent.status != RunStatus::Running)
    });
    agents
}

fn is_shell(item: &SubagentItem) -> bool {
    item.agent_kind == Some(TimelineItemSubagentAgentKind::Shell)
}

fn count_kinds<'a>(items: impl Iterator<Item = &'a SubagentItem>) -> String {
    let (shells, agents): (Vec<_>, Vec<_>) = items.partition(|item| is_shell(item));
    let counts = [(agents.len(), "agent"), (shells.len(), "command")];
    let parts = counts
        .iter()
        .filter(|(count, _)| *count > 0)
        .map(|(count, kind)| pluralize(*count, kind));
    parts.collect::<Vec<_>>().join(", ")
}

/// Quiet suffix on a settled turn's "Worked for X" head when it spawned agents. Background shells are ordinary steps, not
/// counted.
pub fn turn_agent_summary(work: &[TimelineRow]) -> Option<String> {
    let agents: Vec<&SubagentItem> = work
        .iter()
        .filter_map(|row| row.item()?.subagent())
        .filter(|agent| !is_shell(agent))
        .flat_map(|agent| {
            let inside: Vec<_> = workflow_agents(agent).collect();
            if agent.workflow.is_some() && !inside.is_empty() {
                inside
            } else {
                vec![agent]
            }
        })
        .collect();
    if agents.is_empty() {
        return None;
    }
    let base = count_kinds(agents.iter().copied());
    let running = agents
        .iter()
        .filter(|agent| agent.status == RunStatus::Running)
        .count();
    Some(match running {
        0 => base,
        _ if agents.len() == 1 => format!("{base} \u{b7} running"),
        _ => format!("{base} \u{b7} {running} running"),
    })
}

/// Header copy for the composer's background dock when it holds more than one task.
pub fn dock_summary(entries: &[AgentEntry]) -> String {
    let all = count_kinds(entries.iter().map(AgentEntry::item));
    let running = entries.iter().filter(|entry| entry.running()).count();
    let settled = entries.len() - running;
    if running > 0 {
        return if settled == 0 {
            format!("{all} running")
        } else {
            format!("{all} \u{b7} {running} running")
        };
    }
    let failed = entries
        .iter()
        .filter(|entry| entry.item().status == RunStatus::Error)
        .count();
    match (failed, settled - failed) {
        (0, _) => format!("{all} finished"),
        (_, 0) => format!("{all} failed"),
        (failed, ok) => format!("{failed} failed \u{b7} {ok} finished"),
    }
}

// ---- images -----------------------------------------------------------------------------------

/// The image file a finished read looked at, if that's what it read.
pub fn image_read_path(item: &ToolItem) -> Option<&str> {
    let read = item.tool_kind == ToolKind::FileRead && item.status == RunStatus::Success;
    if read {
        image_input_path(&item.input)
    } else {
        None
    }
}

/// An image a turn looked at, for the board under its reply: the path, and the row whose snapshot shows it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct BoardImage {
    pub id: String,
    pub path: String,
}

/// Every image a turn's work read, subagents' included: one per path, in the order first read, showing the last read of
/// it.
pub fn turn_images(rows: &[TimelineRow]) -> Vec<BoardImage> {
    fn visit(item: &Item, latest: &mut IndexMap<String, String>) {
        match &**item {
            TimelineItem::Subagent(agent) => {
                agent.items.iter().for_each(|child| visit(child, latest))
            }
            TimelineItem::Tool(tool) => {
                if let Some(path) = image_read_path(tool) {
                    latest.insert(path.to_owned(), tool.id.clone());
                }
            }
            _ => {}
        }
    }
    let mut latest = IndexMap::new();
    for row in rows {
        match row.group() {
            Some(group) => group
                .entries
                .iter()
                .for_each(|entry| visit(entry, &mut latest)),
            None => row
                .item()
                .into_iter()
                .for_each(|item| visit(item, &mut latest)),
        }
    }
    latest
        .into_iter()
        .map(|(path, id)| BoardImage { id, path })
        .collect()
}
