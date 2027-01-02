//! `stream-scheduler.ts`: when a chat's events are folded into its tab.
//!
//! The first words of a turn in the chat in front, and every event that isn't a streamed piece, fold at once. The pieces
//! after them are joined and fold about 30 times a second. Pieces for a chat behind are joined and kept until it comes
//! to the front, or something else happens in it.

use indexmap::IndexMap;
use klein_wire::{AgentEvent, EventEnvelope};
use std::collections::HashSet;

use crate::events;

/// How far apart streamed text, reasoning and tool output fold for the chat in front, in milliseconds.
pub const STREAM_CADENCE_MS: f64 = 33.0;

/// Events the window shows nothing of, however many come: a tool's input as the agent writes it arrives as `unknown`,
/// dozens a second, and Codex sends its whole diff again after each edit.
pub fn unseen(event: &AgentEvent) -> bool {
    matches!(event, AgentEvent::UnknownShape(_) | AgentEvent::TurnDiff(_))
}

/// A piece of something that goes on: these are what a fast stream is made of.
pub fn is_streamed(event: &AgentEvent) -> bool {
    matches!(
        event,
        AgentEvent::MessageDelta(_) | AgentEvent::ReasoningDelta(_) | AgentEvent::ToolOutput(_)
    )
}

fn join_into(entries: &mut Vec<EventEnvelope>, incoming: EventEnvelope) {
    let last = entries.last_mut().filter(|last| {
        last.input.is_none()
            && incoming.input.is_none()
            && last.session_id == incoming.session_id
            && events::subagent_id(&last.event) == events::subagent_id(&incoming.event)
            && events::turn_id(&last.event) == events::turn_id(&incoming.event)
    });
    match (last.map(|last| &mut last.event), &incoming.event) {
        (Some(AgentEvent::MessageDelta(last)), AgentEvent::MessageDelta(next)) => {
            last.text.push_str(&next.text)
        }
        (Some(AgentEvent::ReasoningDelta(last)), AgentEvent::ReasoningDelta(next)) => {
            last.text.push_str(&next.text)
        }
        (Some(AgentEvent::ToolOutput(last)), AgentEvent::ToolOutput(next))
            if last.tool_id == next.tool_id =>
        {
            last.chunk.push_str(&next.chunk);
        }
        _ => entries.push(incoming),
    }
}

/// What came of a batch of events.
#[derive(Debug, Clone, Default)]
pub struct Pushed {
    /// Events of sessions no tab has yet.
    pub unknown: Vec<EventEnvelope>,
    /// Events to fold into the tabs now.
    pub fold: Vec<EventEnvelope>,
    /// A turn ended, so the chats' list is to be read again.
    pub refresh: bool,
    /// Events that may be worth a notification, each with its session, after the fold.
    pub notify: Vec<(String, AgentEvent)>,
}

#[derive(Debug, Clone)]
pub struct StreamScheduler {
    max_queued: usize,
    waiting: Vec<EventEnvelope>,
    queued: usize,
    due: Option<f64>,
    last_fold: f64,
    behind: IndexMap<String, Vec<EventEnvelope>>,
    spoke: HashSet<String>,
    thought: HashSet<String>,
}

impl StreamScheduler {
    /// `max_queued` pieces fold at once rather than wait.
    pub fn new(max_queued: usize) -> Self {
        Self {
            max_queued,
            waiting: Vec::new(),
            queued: 0,
            due: None,
            last_fold: f64::NEG_INFINITY,
            behind: IndexMap::new(),
            spoke: HashSet::new(),
            thought: HashSet::new(),
        }
    }

    fn drain_behind(&mut self, session: &str) {
        for envelope in self.behind.shift_remove(session).into_iter().flatten() {
            join_into(&mut self.waiting, envelope);
        }
    }

    fn fold(&mut self, now: f64) -> Vec<EventEnvelope> {
        self.due = None;
        self.queued = 0;
        if !self.waiting.is_empty() {
            self.last_fold = now;
        }
        std::mem::take(&mut self.waiting)
    }

    /// `tab_of` tells a session's tab, and `active` is the one in front.
    pub fn push<'t>(
        &mut self,
        batch: impl IntoIterator<Item = EventEnvelope>,
        tab_of: impl Fn(&str) -> Option<&'t str>,
        active: Option<&str>,
        now: f64,
    ) -> Pushed {
        let mut out = Pushed::default();
        let mut immediate = false;
        for envelope in batch {
            // The service keeps these back; one from before that still sends them.
            if unseen(&envelope.event) {
                continue;
            }
            let Some(tab) = tab_of(&envelope.session_id) else {
                out.unknown.push(envelope);
                continue;
            };
            let session = envelope.session_id.clone();
            let ended = matches!(
                envelope.event,
                AgentEvent::TurnCompleted(_) | AgentEvent::TurnFailed(_)
            );
            if ended
                || matches!(
                    envelope.event,
                    AgentEvent::TurnStarted(_) | AgentEvent::SessionEnded(_)
                )
            {
                self.spoke.remove(&session);
                self.thought.remove(&session);
            }
            if !is_streamed(&envelope.event) {
                self.drain_behind(&session);
                out.refresh |= ended;
                out.notify.push((session, envelope.event.clone()));
                self.waiting.push(envelope);
                self.queued += 1;
                immediate = true;
                continue;
            }
            if Some(tab) != active {
                join_into(self.behind.entry(session).or_default(), envelope);
                continue;
            }
            self.drain_behind(&session);
            immediate |= match &envelope.event {
                AgentEvent::MessageDelta(_) => self.spoke.insert(session),
                AgentEvent::ReasoningDelta(_) => self.thought.insert(session),
                _ => false,
            };
            join_into(&mut self.waiting, envelope);
            self.queued += 1;
        }
        if self.waiting.is_empty() {
            return out;
        }
        if immediate
            || self.queued >= self.max_queued
            || (self.due.is_none() && now - self.last_fold >= STREAM_CADENCE_MS)
        {
            out.fold = self.fold(now);
        } else if self.due.is_none() {
            self.due = Some(self.last_fold + STREAM_CADENCE_MS);
        }
        out
    }

    /// When to call `tick`.
    pub fn due(&self) -> Option<f64> {
        self.due
    }

    /// The events to fold now that time passed.
    pub fn tick(&mut self, now: f64) -> Vec<EventEnvelope> {
        if self.due.is_some_and(|due| due <= now) {
            self.fold(now)
        } else {
            Vec::new()
        }
    }

    /// Everything that waits, with what this session kept behind: its chat comes to the front, or is about to be read.
    /// What still waits is older than what was held, and may be this session's own words from when its chat was last in
    /// front.
    pub fn flush_session(&mut self, session: &str, now: f64) -> Vec<EventEnvelope> {
        self.drain_behind(session);
        self.fold(now)
    }

    /// Everything, of every chat.
    pub fn flush_all(&mut self, now: f64) -> Vec<EventEnvelope> {
        let behind = std::mem::take(&mut self.behind);
        self.waiting.extend(behind.into_values().flatten());
        self.fold(now)
    }
}
