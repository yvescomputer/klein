//! `workflows.ts`: a run of many agents (a Claude workflow, an Antigravity swarm, Codex at Ultra) is one subagent item
//! whose own items are its agents. What the chat and the side panel both say about one is worked out here.

use klein_wire::{ProviderId, RunStatus, TimelineItemSubagentState, WorkflowInfo, WorkflowInfoType};

use crate::items::{Item, SubagentItem};
use crate::workgroups::pluralize;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Standing {
    Done,
    Failed,
    Stopped,
    Running,
    Waiting,
    Queued,
}

impl Standing {
    /// In the order the bar and its summary have them.
    pub const ALL: [Self; 6] = [
        Self::Done,
        Self::Failed,
        Self::Stopped,
        Self::Running,
        Self::Waiting,
        Self::Queued,
    ];

    pub fn of(agent: &SubagentItem) -> Self {
        match (&agent.status, &agent.state) {
            (RunStatus::Success, _) => Self::Done,
            (RunStatus::Error, _) => Self::Failed,
            (RunStatus::Canceled, _) => Self::Stopped,
            (_, Some(TimelineItemSubagentState::Waiting)) => Self::Waiting,
            (_, Some(TimelineItemSubagentState::Queued)) => Self::Queued,
            _ => Self::Running,
        }
    }

    /// `STANDING_WORDS`.
    pub fn word(self) -> &'static str {
        match self {
            Self::Done => "Done",
            Self::Failed => "Failed",
            Self::Stopped => "Stopped",
            Self::Running => "Running",
            Self::Waiting => "Waiting",
            Self::Queued => "Not started",
        }
    }
}

/// `WORKFLOW_WORDS`: what sort of run it is.
pub fn workflow_word(run: &WorkflowInfo) -> &'static str {
    match run.r#type {
        WorkflowInfoType::Swarm => "Swarm",
        WorkflowInfoType::Ultra => "Ultra",
        _ => "Workflow",
    }
}

/// `WORKFLOW_PROVIDERS`: whose agent runs such a thing.
pub fn workflow_provider(run: &WorkflowInfo) -> ProviderId {
    match run.r#type {
        WorkflowInfoType::Swarm => ProviderId::Antigravity,
        WorkflowInfoType::Ultra => ProviderId::Codex,
        _ => ProviderId::Claude,
    }
}

/// Its name, or what sort of run it is.
pub fn run_title(item: &SubagentItem, run: &WorkflowInfo) -> String {
    let name = item.name.clone();
    name.unwrap_or_else(|| workflow_word(run).to_owned())
}

/// The kind of run an item is, if it is one.
pub fn workflow_of(item: &Item) -> Option<&WorkflowInfo> {
    item.subagent()?.workflow.as_ref()
}

pub fn workflow_agents(run: &SubagentItem) -> impl Iterator<Item = &SubagentItem> {
    run.items.iter().filter_map(|item| item.subagent())
}

/// Every run in the chat, oldest first. Only the chat's own agent starts them.
pub fn list_workflows(items: &[Item]) -> Vec<Item> {
    let runs = items.iter().filter(|item| workflow_of(item).is_some());
    runs.cloned().collect()
}

fn settled(agent: &SubagentItem) -> bool {
    agent.status != RunStatus::Running
}

fn failed<'a>(agents: impl IntoIterator<Item = &'a SubagentItem>) -> usize {
    let agents = agents.into_iter();
    agents
        .filter(|agent| agent.status == RunStatus::Error)
        .count()
}

/// "5 of 8 finished", or how many there were once it is over.
pub fn workflow_progress(run: &SubagentItem) -> String {
    let agents: Vec<_> = workflow_agents(run).collect();
    let running = !settled(run);
    if agents.is_empty() {
        return if running { "Starting" } else { "" }.to_owned();
    }
    if running {
        let over = agents.iter().filter(|agent| settled(agent)).count();
        return format!("{over} of {} finished", agents.len());
    }
    let count = pluralize(agents.len(), "agent");
    match failed(agents) {
        0 => count,
        failed => format!("{count}, {failed} failed"),
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct WorkflowGroup<'a> {
    /// The phase and how far it is, in words; absent where the run has no phases.
    pub phase: Option<(&'a str, String)>,
    pub agents: Vec<&'a SubagentItem>,
}

/// The agents by phase, in the script's order; agents of no phase come first. Phases nothing was started in yet are
/// listed too.
pub fn workflow_groups(run: &SubagentItem) -> Vec<WorkflowGroup<'_>> {
    let agents: Vec<_> = workflow_agents(run).collect();
    let phases = run.workflow.as_ref().and_then(|run| run.phases.as_deref());
    let phases = phases.unwrap_or_default();
    let loose = agents.iter().copied().filter(|agent| {
        agent
            .phase
            .is_none_or(|phase| phase >= phases.len() as f64)
    });
    let loose = WorkflowGroup {
        phase: None,
        agents: loose.collect(),
    };
    let phases = phases.iter().enumerate().map(|(index, phase)| {
        let own = agents.iter().copied();
        let own: Vec<_> = own
            .filter(|agent| agent.phase == Some(index as f64))
            .collect();
        WorkflowGroup {
            phase: Some((&phase.title, phase_progress(&own, !settled(run)))),
            agents: own,
        }
    });
    let loose = (!loose.agents.is_empty()).then_some(loose);
    loose.into_iter().chain(phases).collect()
}

fn phase_progress(agents: &[&SubagentItem], running: bool) -> String {
    let over = agents.iter().filter(|agent| settled(agent)).count();
    if agents
        .iter()
        .all(|agent| Standing::of(agent) == Standing::Queued)
    {
        return if running { "Not started" } else { "Didn't run" }.to_owned();
    }
    if over < agents.len() {
        return format!("{over} of {} finished", agents.len());
    }
    match failed(agents.iter().copied()) {
        0 => "Done".to_owned(),
        failed => format!("{failed} failed"),
    }
}

/// Past this many, a mark for each agent would be too thin to see.
const MAX_MARKS: usize = 48;

fn count(run: &SubagentItem, standing: Standing) -> usize {
    workflow_agents(run)
        .filter(|agent| Standing::of(agent) == standing)
        .count()
}

/// The bar: a mark per agent, or for a large run one per standing, as wide as its share.
pub fn workflow_marks(run: &SubagentItem) -> Vec<(Standing, usize)> {
    if workflow_agents(run).count() <= MAX_MARKS {
        return workflow_agents(run)
            .map(|agent| (Standing::of(agent), 1))
            .collect();
    }
    let shares = Standing::ALL.map(|standing| (standing, count(run, standing)));
    shares.into_iter().filter(|(_, share)| *share > 0).collect()
}

/// The bar for someone who can't see it.
pub fn workflow_summary(run: &SubagentItem) -> String {
    let counts = Standing::ALL.map(|standing| (count(run, standing), standing.word()));
    let said = counts.iter().filter(|(count, _)| *count > 0);
    said.map(|(count, word)| format!("{count} {}", word.to_lowercase()))
        .collect::<Vec<_>>()
        .join(", ")
}

/// The agent to show when none was picked: the first one at work, else the first.
pub fn shown_agent<'a>(run: &'a SubagentItem, picked: Option<&str>) -> Option<&'a SubagentItem> {
    let agents = || workflow_agents(run);
    agents()
        .find(|agent| Some(agent.sub_id.as_str()) == picked)
        .or_else(|| agents().find(|agent| Standing::of(agent) == Standing::Running))
        .or_else(|| agents().next())
}

/// What was picked to look at: a run, and one of its agents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WorkflowPick {
    pub run: String,
    pub agent: Option<String>,
}

/// The run the panel shows: the picked one, else the chat's latest.
pub fn shown_run<'a>(runs: &'a [Item], pick: Option<&WorkflowPick>) -> Option<&'a Item> {
    runs.iter()
        .find(|run| {
            pick.is_some_and(|pick| run.subagent().is_some_and(|run| run.sub_id == pick.run))
        })
        .or(runs.last())
}
