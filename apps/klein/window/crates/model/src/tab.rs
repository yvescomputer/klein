//! `state.ts`: an open chat or new-chat page, and how its session's events change it.

use klein_wire::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

use crate::events;
use crate::items::{IntoItem, SteerItem, Timeline, TimelineItem, UserItem};
use crate::shared::ipc::is_permission_mode;
use crate::shared::sessions::session_gone;
use crate::time::now;
use crate::timeline::{
    DETACHED, add_codex_questions, apply_event, goes_on, merged, next_id, reopen_turn, settle_turn,
};

/// An open chat, or a new-chat page. Tabs are shared as `Arc<Tab>`: one that says nothing new stays the same pointer.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Tab {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution: Option<TabExecution>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub execution_hint: Option<ExecutionHint>,
    pub id: String,
    pub project_id: String,
    pub connection_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub chat_id: Option<String>,
    /// Assigned on first send for a chat without a project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scratch_dir: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub provider: Option<ProviderId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session_id: Option<String>,
    pub title: String,
    pub status: TabStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
    pub items: Timeline,
    pub running: bool,
    /// Only a fresh, successful turn can trigger a follow-up suggestion.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub completed_turn_id: Option<String>,
    pub ended: bool,
    /// A background result or a manual reminder. Cleared on the next visit.
    pub unread: bool,
    /// How it ended, while the chat's history is unloaded.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unread_end: Option<TabUnreadEnd>,
    /// When the user last stayed on it; unset until they do.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub opened_at: Option<f64>,
    pub mode: PermissionMode,
    /// A stored chat from before Klein kept its mode: `mode` is a placeholder until it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mode_unknown: Option<bool>,
    pub model: Option<String>,
    /// The provider account it runs on, or on a draft the one picked; unset leaves it to the preferred one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
    pub model_change_supported: bool,
    pub attachments_supported: bool,
    /// `null` while discovery is running; the custom model field remains available.
    pub models: Option<Vec<ModelInfo>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model_discovery_error: Option<String>,
    /// A choice for the next send. Keep the running session's settings intact until then.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handoff: Option<TabHandoff>,
    /// `null` leaves it to the provider.
    pub effort: Option<ReasoningEffort>,
    pub effort_supported: bool,
    /// Leave unset to inherit Codex's configured service tier.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fast_mode: Option<bool>,
    /// How the agent takes a steered prompt: mid-turn ("native"), or by stopping the turn for it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub steering: Option<TabSteering>,
    /// Enter can put a message into the running turn without any risk of stopping it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub joins_turns: Option<bool>,
    /// Prompts sent while a turn was running, waiting their turn.
    pub queue: Vec<QueuedPrompt>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<Usage>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limits: Option<Vec<RateLimit>>,
    /// Runs on this machine, so git, files and checkpoints are reachable.
    pub local: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<WorktreeInfo>,
    /// What to put in the composer, e.g. a message being edited in a fork; cleared once it is there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prefill: Option<Prefill>,
    /// Opened from a search result: the match to show, until it has been.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub found: Option<FoundMessage>,
    /// Drafts only: the composer holds text that hasn't been sent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub typed: Option<bool>,
    /// Drafts only: start the chat in its own git worktree.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub isolate: Option<bool>,
    /// Drafts only: the permission mode picked before the session exists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_mode: Option<PermissionMode>,
    /// A subthread: the chat whose agent started it to work for it (start_thread); listed under that chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub started_by: Option<String>,
    /// Drafts only: a top-level thread this chat's agent started as one of its own, which the new chat records.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spawned_from: Option<String>,
    /// Drafts only: the pet (a folder in Klein's pets folder) this chat hatches; its agent may write there.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pet_studio: Option<String>,
    /// Drafts only: files attached before the session exists, staged under `draftAttachmentsId`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub draft_context: Option<Vec<ComposerContextItem>>,
    /// A restore is putting the chat's files back: to before this turn, or "undo" for undoing one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restoring: Option<String>,
    /// The event stream stopped without the session ending (process died,
    /// connection dropped). `reattaching` — main is waiting to pick the remote
    /// session back up by itself; otherwise the tab offers Resume. `removed` —
    /// its server was removed, so Resume waits for it to be added back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lost: Option<TabLost>,
    /// The agent no longer has this chat's session; starting it again goes on in a new one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expired: Option<bool>,
    /// Cold because its agent was ended for being idle, not because Klein
    /// restarted: everything shown is still right, unless the chat no longer
    /// has this many messages.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asleep: Option<TabAsleep>,
    /// Reopened after a close: what its pane held then, put back when the pane mounts.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reopened: Option<ReopenedView>,
    /// Kept at the start of its project group and protected from bulk close.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned: Option<bool>,
}

impl Tab {
    /// Whether anything about it differs. The timelines are told apart by pointer first: comparing them costs most, and
    /// they differ on nearly every event.
    fn same(&self, other: &Self) -> bool {
        self.items.same(&other.items) && self == other
    }

    /// Runs on a project, a server's folder or a scratch folder in the group `group` heads.
    pub fn group(&self) -> String {
        crate::project_groups::group_of(&self.project_id)
    }

    pub fn is_pinned(&self) -> bool {
        self.pinned == Some(true)
    }
}

/// Adds a prompt to the queue: ahead of what a Stop left waiting, unless another chat's agent sent it.
pub fn enqueue(queue: &[QueuedPrompt], prompt: QueuedPrompt) -> Vec<QueuedPrompt> {
    let held = queue
        .iter()
        .position(|entry| prompt.from.is_none() && entry.held == Some(true));
    let mut next = queue.to_vec();
    next.insert(held.unwrap_or(queue.len()), prompt);
    next
}

fn some<T>(entries: &[T]) -> Option<Vec<T>>
where
    T: Clone,
{
    (!entries.is_empty()).then(|| entries.to_vec())
}

/// What a tab becomes once its first prompt started a session: the prompt may already be pending, or recorded.
pub fn bind_first_prompt(
    tab: &Tab,
    prompt: &UserItem,
    notices: &[TimelineItem],
) -> (Timeline, Vec<QueuedPrompt>) {
    let turn = prompt.turn_id.as_deref();
    let index = tab.items.iter().position(|item| {
        item.user()
            .is_some_and(|user| user.turn_id.as_deref() == turn)
    });
    let mut items = tab.items.to_vec();
    let started = notices
        .iter()
        .cloned()
        .map(IntoItem::into_item)
        .chain([prompt.clone().into_item()]);
    // Keep the prompt's position ahead of any early reply.
    let (from, to) = index.map_or((items.len(), items.len()), |at| (at, at + 1));
    items.splice(from..to, started);
    let queue = tab
        .queue
        .iter()
        .filter(|entry| Some(entry.turn_id.as_str()) != turn)
        .cloned()
        .collect();
    (Timeline::new(items), queue)
}

fn is_prompt_of(item: &TimelineItem, turn: Option<&str>) -> bool {
    item.user()
        .is_some_and(|user| user.turn_id.as_deref() == turn)
}

/// Folds one session event into a tab: its timeline, and what runs in it. `active` is the tab in front; `input` the
/// prompt that came with the event.
pub fn apply_to_tab(
    tab: &Arc<Tab>,
    event: &AgentEvent,
    active: bool,
    input: Option<&TranscriptMessage>,
) -> Arc<Tab> {
    let turn = events::turn_id(event);
    let mut before = Arc::clone(tab);
    if let (Some(input), Some(turn)) = (input, turn)
        && matches!(
            event,
            AgentEvent::TurnQueued(_) | AgentEvent::TurnStarted(_) | AgentEvent::TurnSteered(_)
        )
        && !tab.queue.iter().any(|entry| entry.turn_id == turn)
        && !tab.items.iter().any(|item| is_prompt_of(item, Some(turn)))
    {
        let prompt = QueuedPrompt {
            turn_id: turn.to_owned(),
            text: input.text.clone(),
            attachments: input.attachments.clone().unwrap_or_default(),
            references: input.references.clone(),
            from: input.from.clone(),
            ..QueuedPrompt::default()
        };
        Arc::make_mut(&mut before).queue = enqueue(&tab.queue, prompt);
    }
    let tab = before;
    if tab.local
        && let AgentEvent::MessageCompleted(message) = event
        && let Some(question) = &message.async_question
    {
        return Arc::new(Tab {
            items: add_codex_questions(&tab.items, question),
            ..Tab::clone(&tab)
        });
    }
    let mut next = Tab {
        items: apply_event(&tab.items, event),
        ..Tab::clone(&tab)
    };
    let unstarted = |queue: &[QueuedPrompt]| -> Vec<QueuedPrompt> {
        queue
            .iter()
            .filter(|entry| Some(entry.turn_id.as_str()) != turn)
            .cloned()
            .collect()
    };
    match event {
        AgentEvent::SessionStarted(event) => {
            if event.model.is_some() {
                next.model = event.model.clone();
            }
            // An older remote server still sends the agent's native mode names.
            if let Some(mode) = event.mode.as_ref().filter(|mode| is_permission_mode(mode)) {
                next.mode = mode.clone();
            }
            // Claude Code says how it takes a steered prompt only once it runs.
            if event
                .steering
                .as_ref()
                .is_some_and(|steering| steering.as_str() != "native")
            {
                next.steering = Some(TabSteering::Emulated);
                next.joins_turns = Some(false);
            }
        }
        AgentEvent::ModelChanged(event) => next.model = Some(event.model.clone()),
        // Also the agent's own changes, e.g. Claude leaving plan mode.
        AgentEvent::ModeChanged(event) if is_permission_mode(&event.mode) => {
            next.mode = event.mode.clone()
        }
        AgentEvent::TurnQueued(event) => {
            // Said again when Stop leaves it waiting and when it no longer is, when the agent gives it back unread, and
            // when its words were edited, here or on another device.
            let held = (event.held == Some(true)).then_some(true);
            for entry in next
                .queue
                .iter_mut()
                .filter(|entry| Some(entry.turn_id.as_str()) == turn)
            {
                entry.held = held;
                if event.returned == Some(true) || entry.joining != Some(true) {
                    entry.joining = None;
                }
                if let Some(input) = input.filter(|input| input.text != entry.text) {
                    entry.text = input.text.clone();
                    entry.references = input.references.clone();
                }
            }
        }
        AgentEvent::TurnStarted(event) => {
            next.completed_turn_id = None;
            next.running = true;
            let index = next.items.iter().rposition(|item| is_prompt_of(item, turn));
            // A queued prompt takes its place in the conversation once it starts.
            let queued = tab
                .queue
                .iter()
                .find(|entry| Some(entry.turn_id.as_str()) == turn);
            if queued.is_some() {
                next.queue = unstarted(&tab.queue);
            }
            let seeded = next
                .items
                .last()
                .and_then(|item| item.user())
                .filter(|user| user.turn_id.is_none())
                .cloned();
            if let Some(queued) = queued.filter(|_| index.is_none()) {
                next.items = next.items.with_last(UserItem {
                    at: Some(event.timestamp),
                    local_at: (!tab.local).then(now),
                    turn_id: Some(queued.turn_id.clone()),
                    ..prompt_item(queued)
                });
            } else if input.is_none() && (tab.local || seeded.is_none()) && index.is_none() {
                // No prompt of ours: the agent started it itself, e.g. Claude taking up a background agent's report. A
                // remote replay seeds its prompt below.
                next.items = reopen_turn(&next.items);
            } else if !tab.local {
                // A prompt sent while idle was stamped by this machine, but its turn ends on the agent's clock, which
                // on a server may run differently: take the start from the server too, so "Worked for" uses one clock.
                match (index, seeded) {
                    (Some(index), _) => {
                        if let Some(prompt) = next.items[index].user() {
                            // A held prompt's wait for the server isn't the agent's work.
                            let sent = prompt
                                .local_at
                                .or(prompt.at)
                                .filter(|_| prompt.waiting != Some(true));
                            let prompt = UserItem {
                                waiting: None,
                                at: Some(event.timestamp),
                                local_at: Some(sent.unwrap_or_else(now)),
                                ..prompt.clone()
                            };
                            next.items = next.items.with(index, prompt);
                        }
                    }
                    // Replayed after a relaunch: the prompt came back from the transcript without its turn, and nothing
                    // of the turn was saved after it.
                    (None, Some(prompt)) if turn.is_some() => {
                        let prompt = UserItem {
                            at: Some(event.timestamp),
                            turn_id: turn.map(str::to_owned),
                            ..prompt
                        };
                        next.items = next.items.with(next.items.len() - 1, prompt);
                    }
                    _ => {}
                }
            }
        }
        AgentEvent::TurnSteered(event) => {
            // A steered prompt joins the running turn's conversation where the agent took it.
            if let Some(steered) = tab
                .queue
                .iter()
                .find(|entry| Some(entry.turn_id.as_str()) == turn)
            {
                next.queue = unstarted(&tab.queue);
                let local_at = (!tab.local).then(now);
                next.items = next.items.with_last(SteerItem {
                    local_at,
                    ..steer_item(steered, event.timestamp)
                });
            }
        }
        AgentEvent::TurnFailed(event) => match event.error.code.as_deref().unwrap_or_default() {
            "QUEUE_CANCELED" => next.queue = unstarted(&tab.queue),
            // The connection went, not the turn: it keeps running on its server.
            DETACHED => {}
            _ => {
                next.running = false;
                next.unread |= !active;
            }
        },
        AgentEvent::TurnCompleted(event) => {
            if event.result.stop_reason == StopReason::Completed {
                next.completed_turn_id = Some(event.result.turn_id.clone());
            }
            next.running = false;
            next.unread |= !active;
        }
        AgentEvent::UsageUpdated(event) => {
            next.usage = Some(added_usage(tab.usage.as_ref(), &event.usage))
        }
        AgentEvent::LimitsUpdated(event) => next.limits = Some(event.limits.clone()),
        AgentEvent::Notice(event) => {
            if let Some(switch) = &event.account_switch {
                next.account = Some(switch.to.id.clone());
            }
        }
        AgentEvent::SessionError(event) => {
            next.running = false;
            if session_gone(&event.error.message) {
                next.expired = Some(true);
            }
        }
        AgentEvent::SessionEnded(_) => {
            next.running = false;
            next.ended = true;
        }
        _ => {}
    }
    // The whole app renders for a new tab, so one that says nothing new stays the old one.
    if tab.same(&next) { tab } else { Arc::new(next) }
}

/// What an event says of the usage, over what was known before.
fn added_usage(known: Option<&Usage>, said: &Usage) -> Usage {
    let known = known.cloned().unwrap_or_default();
    Usage {
        input_tokens: said.input_tokens.or(known.input_tokens),
        output_tokens: said.output_tokens.or(known.output_tokens),
        cached_input_tokens: said.cached_input_tokens.or(known.cached_input_tokens),
        reasoning_tokens: said.reasoning_tokens.or(known.reasoning_tokens),
        context_used: said.context_used.or(known.context_used),
        context_window: said.context_window.or(known.context_window),
        cost_usd: said.cost_usd.or(known.cost_usd),
    }
}

fn prompt_item(entry: &QueuedPrompt) -> UserItem {
    UserItem {
        id: next_id(),
        text: entry.text.clone(),
        attachments: some(&entry.attachments),
        references: entry.references.clone(),
        from: entry.from.clone(),
        ..UserItem::default()
    }
}

fn steer_item(entry: &QueuedPrompt, at: f64) -> SteerItem {
    SteerItem {
        id: next_id(),
        text: entry.text.clone(),
        attachments: some(&entry.attachments),
        references: entry.references.clone(),
        from: entry.from.clone(),
        at,
        local_at: None,
    }
}

/// One event for a tab, with the prompt that came with it.
pub type TabEvent<'a> = (&'a AgentEvent, Option<&'a TranscriptMessage>);

/// Folds a batch of events for one tab. Runs of deltas of one text go as one, so a burst of tokens copies the timeline
/// once.
pub fn apply_events_to_tab(tab: &Arc<Tab>, batch: &[TabEvent], active: bool) -> Arc<Tab> {
    let runs = batch.chunk_by(|(event, input), (next, later)| {
        input.is_none() && later.is_none() && goes_on(event, next)
    });
    runs.fold(Arc::clone(tab), |tab, run| {
        let (event, input) = run[0];
        if run.len() == 1 {
            return apply_to_tab(&tab, event, active, input);
        }
        let event = merged(event.clone(), run[1..].iter().map(|(event, _)| *event));
        apply_to_tab(&tab, &event, active, None)
    })
}

/// Folds a frame's session events into the open tabs; `None` when none of them changed.
pub fn apply_session_events(
    tabs: &[Arc<Tab>],
    events: &[EventEnvelope],
    active_tab_id: Option<&str>,
) -> Option<Vec<Arc<Tab>>> {
    let mut next: Option<Vec<Arc<Tab>>> = None;
    for (at, tab) in tabs.iter().enumerate() {
        let Some(session) = &tab.session_id else {
            continue;
        };
        let batch: Vec<TabEvent> = events
            .iter()
            .filter(|envelope| envelope.session_id == *session)
            .map(|envelope| (&envelope.event, envelope.input.as_ref()))
            .collect();
        if batch.is_empty() {
            continue;
        }
        let updated = apply_events_to_tab(tab, &batch, Some(tab.id.as_str()) == active_tab_id);
        if !Arc::ptr_eq(&updated, tab) {
            next.get_or_insert_with(|| tabs.to_vec())[at] = updated;
        }
    }
    next
}

/// A remote session reattached: the server says which turn runs, which prompts it still queues and which turns it
/// finished meanwhile. Queued prompts it started take their place in the conversation; the second list are the ones it
/// never knew, which won't run. When it replays what it did, those events place the prompts and end the turns.
pub fn restore_tab(tab: &Tab, restored: &SessionRestored, at: f64) -> (Tab, Vec<QueuedPrompt>) {
    let has = |ids: &[String], entry: &QueuedPrompt| ids.contains(&entry.turn_id);
    let steered = |entry: &QueuedPrompt| {
        has(
            restored.steered_turn_ids.as_deref().unwrap_or_default(),
            entry,
        )
    };
    let settled = |entry: &QueuedPrompt| has(&restored.settled_turn_ids, entry);
    let started = |entry: &QueuedPrompt| {
        !steered(entry)
            && (restored.active_turn_id.as_ref() == Some(&entry.turn_id) || settled(entry))
    };
    let queued = |entry: &QueuedPrompt| has(&restored.queued_turn_ids, entry);
    let unknown = |entry: &&QueuedPrompt| !queued(entry) && !steered(entry) && !started(entry);
    let dropped: Vec<QueuedPrompt> = tab.queue.iter().filter(unknown).cloned().collect();
    // Events follow that place the prompts and end the turns.
    if restored.replayed == Some(true) {
        let queue = tab.queue.iter().filter(|entry| !unknown(entry));
        let next = Tab {
            lost: None,
            ended: false,
            running: restored.running,
            queue: queue.cloned().collect(),
            ..tab.clone()
        };
        return (next, dropped);
    }
    let mut items = tab.items.clone();
    for entry in tab.queue.iter().filter(|entry| steered(entry)) {
        items = items.with_last(steer_item(entry, at));
    }
    // The turn that was running ended while detached, so nothing settled it.
    if !restored.running || tab.queue.iter().any(started) {
        items = settle_turn(&items, at);
    }
    for entry in tab.queue.iter().filter(|entry| started(entry)) {
        items = items.with_last(UserItem {
            at: Some(at),
            turn_id: Some(entry.turn_id.clone()),
            ..prompt_item(entry)
        });
        if settled(entry) {
            items = settle_turn(&items, at);
        }
    }
    let held = restored.held_turn_ids.as_deref().unwrap_or_default();
    let queue = tab
        .queue
        .iter()
        .filter(|entry| queued(entry))
        .map(|entry| QueuedPrompt {
            held: has(held, entry).then_some(true),
            ..entry.clone()
        });
    let next = Tab {
        lost: None,
        ended: false,
        running: restored.running,
        queue: queue.collect(),
        items,
        ..tab.clone()
    };
    (next, dropped)
}
