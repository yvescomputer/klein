//! What every agent event has, whatever it says.

use klein_wire::{AgentEvent, PermissionRequest, ProviderId};
use serde_json::Value;

macro_rules! each {
    ($event:expr, $shape:ident => $read:expr, $unknown:ident => $other:expr) => {
        match $event {
            AgentEvent::SessionStarted($shape) => $read,
            AgentEvent::SessionEnded($shape) => $read,
            AgentEvent::SessionError($shape) => $read,
            AgentEvent::TurnStarted($shape) => $read,
            AgentEvent::TurnQueued($shape) => $read,
            AgentEvent::TurnCompleted($shape) => $read,
            AgentEvent::TurnFailed($shape) => $read,
            AgentEvent::TurnSteered($shape) => $read,
            AgentEvent::MessageDelta($shape) => $read,
            AgentEvent::MessageCompleted($shape) => $read,
            AgentEvent::ReasoningStarted($shape) => $read,
            AgentEvent::ReasoningDelta($shape) => $read,
            AgentEvent::ReasoningCompleted($shape) => $read,
            AgentEvent::TurnDiff($shape) => $read,
            AgentEvent::LimitsUpdated($shape) => $read,
            AgentEvent::ChecklistUpdated($shape) => $read,
            AgentEvent::ToolStarted($shape) => $read,
            AgentEvent::ToolOutput($shape) => $read,
            AgentEvent::ToolCompleted($shape) => $read,
            AgentEvent::FileChanged($shape) => $read,
            AgentEvent::PermissionRequested($shape) => $read,
            AgentEvent::PermissionResolved($shape) => $read,
            AgentEvent::UsageUpdated($shape) => $read,
            AgentEvent::SubagentStarted($shape) => $read,
            AgentEvent::SubagentUpdated($shape) => $read,
            AgentEvent::WorkflowMessage($shape) => $read,
            AgentEvent::SubagentCompleted($shape) => $read,
            AgentEvent::ModeChanged($shape) => $read,
            AgentEvent::EffortChanged($shape) => $read,
            AgentEvent::ModelChanged($shape) => $read,
            AgentEvent::Notice($shape) => $read,
            AgentEvent::McpConnected($shape) => $read,
            AgentEvent::UnknownShape($shape) => $read,
            AgentEvent::Unknown($unknown) => $other,
        }
    };
}

pub fn turn_id(event: &AgentEvent) -> Option<&str> {
    each!(event, shape => shape.turn_id.as_deref(), value => value.get("turnId")?.as_str())
}

/// The subagent it happened in, rather than the session's own agent.
pub fn subagent_id(event: &AgentEvent) -> Option<&str> {
    each!(event, shape => shape.subagent_id.as_deref(), value => value.get("subagentId")?.as_str())
}

pub fn timestamp(event: &AgentEvent) -> f64 {
    each!(event, shape => shape.timestamp, value => value.get("timestamp").and_then(Value::as_f64).unwrap_or_default())
}

pub fn provider(event: &AgentEvent) -> ProviderId {
    each!(event, shape => shape.provider.clone(), value => {
        ProviderId::from(value.get("provider").and_then(Value::as_str).unwrap_or_default())
    })
}

pub fn async_question(event: &AgentEvent) -> Option<&PermissionRequest> {
    each!(event, shape => shape.async_question.as_ref(), _value => None)
}

/// A tool call that started without an input: JSON leaves out what TypeScript had as `undefined`, and the event no
/// longer reads as its type. `None` for any other event.
pub fn mended(event: &AgentEvent) -> Option<AgentEvent> {
    let AgentEvent::Unknown(value) = event else {
        return None;
    };
    if value.get("type")? != "tool.started" || value.get("tool")?.get("input").is_some() {
        return None;
    }
    let mut value = value.clone();
    value
        .get_mut("tool")?
        .as_object_mut()?
        .insert("input".to_owned(), Value::Null);
    let event: AgentEvent = serde_json::from_value(value).ok()?;
    (!matches!(event, AgentEvent::Unknown(_))).then_some(event)
}

/// Events the window shows nothing of, however many come (`shared/unseen-events.ts`). The service leaves them out.
pub fn unseen(event: &AgentEvent) -> bool {
    matches!(event, AgentEvent::UnknownShape(_) | AgentEvent::TurnDiff(_))
}
