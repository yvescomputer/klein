//! `return-line.ts`: where a chat was left, for coming back to it: all from the chat's own record.

use klein_wire::{ChatChecklist, ChecklistItemStatus, ChecklistStatus, ChecklistStep};

use crate::attention::{
    Attention, attention_line, attention_of, awaiting_approval, excerpt, last_turn_end,
};
use crate::chat_visits::Return;
use crate::js;
use crate::tab::Tab;
use crate::turn_result::last_result_label;

#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WhereItStopped {
    pub asked: String,
    /// The message that asked it, to go back to.
    pub asked_id: String,
    /// `None` while it waits for the user: the request over the line says so.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ended: Option<String>,
    /// Files the last turn changed.
    pub files: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next: Option<String>,
    /// The checklist step `next` names, when the agent can be told to go on with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<ChecklistStep>,
}

/// Whether to say where a chat was left: after a day always, sooner only if it finished or asked something meanwhile.
pub fn worth_saying(tab: &Tab, back: &Return) -> bool {
    let last = || tab.items.iter().rev().find_map(|item| item.user());
    back.long
        || awaiting_approval(tab)
        || last().is_some_and(|prompt| prompt.turn_ended_at.unwrap_or_default() > back.since)
}

/// What was asked last, how it ended and what's next.
pub fn where_it_stopped(tab: &Tab, checklist: Option<&ChatChecklist>) -> Option<WhereItStopped> {
    let items = &tab.items;
    let asked =
        |prompt: &&crate::items::UserItem| prompt.from.is_none() && !js::is_blank(&prompt.text);
    let prompt = items
        .iter()
        .rev()
        .filter_map(|item| item.user())
        .find(asked)?;
    let asked = WhereItStopped {
        asked: excerpt(&prompt.text, 90),
        asked_id: prompt.id.clone(),
        ..WhereItStopped::default()
    };
    if awaiting_approval(tab) {
        let question = attention_of(tab) == Some(Attention::Question);
        let what = match attention_line(tab, attention_of(tab)) {
            Some(line) => format!(" \u{201c}{line}\u{201d}"),
            None => if question {
                " its question"
            } else {
                " its request"
            }
            .to_owned(),
        };
        let verb = if question { "Answer" } else { "Allow or deny" };
        return Some(WhereItStopped {
            next: Some(format!("{verb}{what}")),
            ..asked
        });
    }
    let open = items
        .meta()
        .pending_permission
        .as_ref()
        .and_then(|item| item.permission());
    let step = checklist.and_then(|checklist| {
        let in_status = |status| checklist.items.iter().find(|entry| entry.status == status);
        in_status(ChecklistStatus::InProgress).or_else(|| in_status(ChecklistStatus::Pending))
    });
    let plan = || {
        let plan = items.iter().rev().find_map(|item| item.plan())?;
        plan.steps
            .iter()
            .find(|entry| entry.status != ChecklistItemStatus::Completed)
            .map(|entry| &entry.text)
    };
    let text = if checklist.is_some() {
        step.map(|step| &step.text)
    } else {
        plan()
    };
    let result = crate::last_result::last_result(items);
    let ended = match last_turn_end(tab) {
        crate::timeline::TurnEnd::Done => "Finished",
        crate::timeline::TurnEnd::Failed => "Failed",
        crate::timeline::TurnEnd::Stopped => "Stopped",
    };
    let ended = std::iter::once(ended)
        .chain(last_result_label(items))
        .collect::<Vec<_>>()
        .join(" \u{b7} ");
    Some(WhereItStopped {
        ended: Some(ended),
        files: result.files,
        next: match open {
            Some(open) => Some(format!(
                "Answer \u{201c}{}\u{201d}",
                excerpt(&open.request.title, 80)
            )),
            None => text.map(|text| excerpt(text, 90)),
        },
        step: step.filter(|_| open.is_none()).cloned(),
        ..asked
    })
}
