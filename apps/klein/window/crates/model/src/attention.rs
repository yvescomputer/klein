//! `attention.ts`: which chats need the user, why, and which one comes next.

use klein_wire::{
    NotifyKind, PendingApproval, PermissionKind, PermissionRequest, TabStatus, TabUnreadEnd,
    TimelineItemNoticeLevel,
};
use std::sync::Arc;

use crate::js::{self, re};
use crate::tab::Tab;
use crate::timeline::{TurnEnd, pending_permission};

const EXCERPT_LENGTH: usize = 140;

/// `*one*` and `_one_` without their marks, where no word goes on behind them.
fn without_emphasis(text: &str) -> String {
    let pattern = re!(r"(^|[^\w*])[*_]([^*_\s][^*_]*?)[*_]");
    let mut out = String::with_capacity(text.len());
    let (mut copied, mut from) = (0, 0);
    while let Some(found) = pattern.captures_at(text, from) {
        let (start, end) = found
            .get(0)
            .map_or((0, 0), |whole| (whole.start(), whole.end()));
        let next = text[end..].chars().next();
        if next.is_some_and(|next| next.is_ascii_alphanumeric() || matches!(next, '_' | '*')) {
            from = start + text[start..].chars().next().map_or(1, char::len_utf8);
            continue;
        }
        out.push_str(&text[copied..start]);
        out.push_str(&found[1]);
        out.push_str(&found[2]);
        (copied, from) = (end, end);
    }
    out.push_str(&text[copied..]);
    out
}

/// A reply as notification text: Markdown reduced to its words (notification servers show `**` and backticks
/// literally), cut at a word boundary without splitting an emoji.
pub fn notification_excerpt(text: &str) -> String {
    excerpt(text, EXCERPT_LENGTH)
}

/// The same with a limit of its own, in characters.
pub fn excerpt(text: &str, limit: usize) -> String {
    let text = re!(r"(?m)^\s*(?:```|~~~).*$").replace_all(text, "");
    let text = re!(r"!?\[([^\]]*)\]\([^)]*\)").replace_all(&text, "$1");
    let text = re!(r"(?m)^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)")
        .replace_all(&text, "");
    let text = re!(r"\*\*(.+?)\*\*|__(.+?)__").replace_all(&text, "$1$2");
    let text = without_emphasis(&text);
    let text = re!(r"`+([^`]*)`+").replace_all(&text, "$1");
    let plain = js::one_line(&text);
    let Some((end, _)) = plain.char_indices().nth(limit) else {
        return plain;
    };
    let cut = &plain[..end];
    let words = match cut.rfind(' ') {
        Some(space) if js::units_at(cut, space) * 2 > limit => &cut[..space],
        _ => cut,
    };
    let trailing = |char: char| {
        js::is_space(char) || matches!(char, '.' | ',' | ';' | ':' | '!' | '?' | '\u{2026}' | '-')
    };
    format!("{}\u{2026}", words.trim_end_matches(trailing))
}

/// Whether a chat waits for an answer. A follow-up question stays answerable after a successful turn.
pub fn awaiting_approval(tab: &Tab) -> bool {
    pending_permission(&tab.items)
        .is_some_and(|pending| tab.running || pending.reply_via_prompt == Some(true))
}

/// Every approval the chats are still waiting on.
pub fn open_approvals(tabs: &[Arc<Tab>]) -> Vec<PendingApproval> {
    let waiting = tabs.iter().filter(|tab| awaiting_approval(tab));
    waiting
        .filter_map(|tab| {
            tab.session_id
                .as_ref()
                .map(|owner| (owner, open_request_ids(tab)))
        })
        .flat_map(|(owner, ids)| {
            ids.iter().map(|id| PendingApproval {
                owner: owner.clone(),
                request_id: id.clone(),
            })
        })
        .collect()
}

/// The ids of the requests a chat has left unanswered.
pub fn open_request_ids(tab: &Tab) -> &[String] {
    &tab.items.meta().open_permission_ids
}

/// The window title window managers, switchers and bars show: the chat in front, marked when any chat is waiting on an
/// approval.
pub fn window_title(tabs: &[Arc<Tab>], active: Option<&Tab>) -> String {
    let base = active.map_or_else(
        || "Klein".to_owned(),
        |active| format!("{} \u{2014} Klein", active.title),
    );
    if tabs.iter().any(|tab| awaiting_approval(tab)) {
        format!("\u{25cf} {base}")
    } else {
        base
    }
}

/// Why a chat needs the user: blocked on an approval or a question, or done (or failed, or stopped short) with a reply
/// nobody has looked at yet.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Attention {
    Approval,
    Question,
    Done,
    Failed,
    Stopped,
}

impl Attention {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Approval => "approval",
            Self::Question => "question",
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Stopped => "stopped",
        }
    }

    /// The badge's word, the same in the strip, the sidebar and the palette.
    pub fn label(self) -> &'static str {
        match self {
            Self::Approval => "Approval",
            Self::Question => "Question",
            Self::Done => "Done",
            Self::Failed => "Failed",
            Self::Stopped => "Stopped",
        }
    }

    /// What the badge says in a tooltip or to a screen reader.
    pub fn description(self) -> &'static str {
        match self {
            Self::Approval => "Waiting on your approval",
            Self::Question => "Waiting on your answer",
            Self::Done => "Finished since you last looked",
            Self::Failed => "Failed since you last looked",
            Self::Stopped => "Stopped since you last looked",
        }
    }

    /// Blocked on an approval or a question, rather than finished unseen.
    pub fn is_waiting(self) -> bool {
        matches!(self, Self::Approval | Self::Question)
    }

    /// Answering comes first: a blocked agent is idle until the user acts, a finished one isn't.
    fn rank(self) -> u8 {
        u8::from(!self.is_waiting())
    }
}

impl From<TurnEnd> for Attention {
    fn from(end: TurnEnd) -> Self {
        match end {
            TurnEnd::Done => Self::Done,
            TurnEnd::Failed => Self::Failed,
            TurnEnd::Stopped => Self::Stopped,
        }
    }
}

/// Whether something that happened in a background chat is worth interrupting for: it needs an answer or went wrong. One
/// that simply ended waits in the sidebar, unless every finish, or this chat's, was asked for.
pub fn interrupts(kind: &NotifyKind, finished: bool, watched: bool) -> bool {
    match kind {
        NotifyKind::Done => finished || watched,
        // Someone pressed Stop; a limit or a lost connection isn't sent as this.
        NotifyKind::Stopped => watched,
        _ => true,
    }
}

pub fn attention_of(tab: &Tab) -> Option<Attention> {
    if awaiting_approval(tab) {
        let question =
            open_request(tab).is_some_and(|request| request.kind == PermissionKind::Question);
        return Some(if question {
            Attention::Question
        } else {
            Attention::Approval
        });
    }
    // `unread` is set when a background turn ends and cleared when the tab is shown.
    (tab.unread && !tab.running).then(|| last_turn_end(tab).into())
}

/// Long enough for any list width, in UTF-16 units; the row fades what doesn't fit.
const LINE_LENGTH: usize = 120;

/// What a request is about, in a line: the command, the question, or what the agent calls it.
fn request_line(request: &PermissionRequest) -> String {
    // A command keeps its own characters: `*` and `_` aren't Markdown there.
    if let Some(command) = request
        .command
        .as_deref()
        .filter(|command| !command.is_empty())
    {
        return js::head(&js::one_line(command), LINE_LENGTH).to_owned();
    }
    let question = request
        .questions
        .as_ref()
        .and_then(|questions| questions.first());
    excerpt(
        question.map_or(&request.title, |question| &question.question),
        LINE_LENGTH,
    )
}

/// Where an error's first sentence ends, or the raw reply some agents append begins.
fn first_part_ends(text: &str) -> Option<usize> {
    let reply = re!(r#"\s*[{\[]""#).find(text).map(|found| found.start());
    let sentence = text.char_indices().find_map(|(at, char)| {
        let before = text[..at].strip_suffix(['.', '!', '?'])?;
        let word = before
            .chars()
            .rev()
            .take_while(|char| !js::is_space(*char) && *char != '.');
        (js::is_space(char) && word.map(char::len_utf16).sum::<usize>() >= 2).then_some(at)
    });
    [reply, sentence].into_iter().flatten().min()
}

/// The first sentence of an error, without the raw reply some agents append. The chat has all of it.
fn error_line(message: &str) -> Option<String> {
    let text = excerpt(message, 1_000);
    let first = &text[..first_part_ends(&text).unwrap_or(text.len())];
    let first = first.trim_end_matches(|char| js::is_space(char) || matches!(char, '.' | ':'));
    let line = js::head(if first.is_empty() { &text } else { first }, LINE_LENGTH);
    (!line.is_empty()).then(|| line.to_owned())
}

/// The request a chat is stopped on.
pub fn open_request(tab: &Tab) -> Option<&PermissionRequest> {
    pending_permission(&tab.items).map(|pending| &pending.request)
}

/// What a chat under Needs you is about: the command to allow, the question to answer, or why it failed. `None` when its
/// history isn't loaded.
pub fn attention_line(tab: &Tab, kind: Option<Attention>) -> Option<String> {
    if kind?.is_waiting() {
        return open_request(tab)
            .map(request_line)
            .filter(|line| !line.is_empty());
    }
    if kind != Some(Attention::Failed) {
        return None;
    }
    if let Some(error) = &tab.error {
        return error_line(error);
    }
    let turn = tab
        .items
        .iter()
        .rev()
        .take_while(|item| item.user().is_none());
    let mut notices = turn.filter_map(|item| item.notice());
    error_line(
        &notices
            .find(|notice| notice.level == TimelineItemNoticeLevel::Error)?
            .message,
    )
}

/// How the last turn ended, in the chat's own words: failed, stopped, or done.
pub fn last_turn_end(tab: &Tab) -> TurnEnd {
    // Its agent didn't start, so nothing said before is the news.
    if tab.status == TabStatus::Error {
        return TurnEnd::Failed;
    }
    match &tab.unread_end {
        Some(TabUnreadEnd::Failed) if tab.items.is_empty() => TurnEnd::Failed,
        Some(_) if tab.items.is_empty() => TurnEnd::Stopped,
        _ => tab.items.meta().last_turn_end,
    }
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttentionEntry {
    pub tab: Arc<Tab>,
    pub kind: Attention,
}

/// Every chat that needs the user, approvals and questions first, then finished ones, each in tab order.
pub fn attention_queue(tabs: &[Arc<Tab>]) -> Vec<AttentionEntry> {
    let entry = |tab: &Arc<Tab>| {
        attention_of(tab).map(|kind| AttentionEntry {
            tab: Arc::clone(tab),
            kind,
        })
    };
    let mut entries: Vec<AttentionEntry> = tabs.iter().filter_map(entry).collect();
    entries.sort_by_key(|entry| entry.kind.rank());
    entries
}

/// Where a "needs you" jump landed: the chat, what it needed then, and every request left waiting on the user at that
/// moment (by chat), so the next jump can tell an approval it walked past from one asked since.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttentionMark {
    pub tab_id: String,
    pub kind: Attention,
    pub asked: Vec<String>,
}

fn asked_key(tab: &Tab, request_id: &str) -> String {
    format!("{}/{request_id}", tab.id)
}

pub fn mark_jump(tabs: &[Arc<Tab>], entry: &AttentionEntry) -> AttentionMark {
    let waiting = tabs.iter().filter(|tab| awaiting_approval(tab));
    let asked = waiting.flat_map(|tab| open_request_ids(tab).iter().map(|id| asked_key(tab, id)));
    AttentionMark {
        tab_id: entry.tab.id.clone(),
        kind: entry.kind,
        asked: asked.collect(),
    }
}

/// The chat the "needs you" shortcut goes to from the active one: the next in the queue after it, wrapping around.
/// Showing a finished chat clears its badge and drops it from the queue, so `left` (where the last jump went, while the
/// user is still there) keeps the place: from a finished chat just seen, the next finished one follows rather than the
/// queue starting over. An approval or question asked since that jump still comes first. With `waiting_only`, finished
/// chats are left out.
pub fn next_attention(
    tabs: &[Arc<Tab>],
    active_id: Option<&str>,
    left: Option<&AttentionMark>,
    waiting_only: bool,
) -> Option<AttentionEntry> {
    let mut queue = attention_queue(tabs);
    queue.retain(|entry| !waiting_only || entry.kind.is_waiting());
    let (current, others): (Vec<_>, Vec<_>) = queue
        .into_iter()
        .partition(|entry| Some(entry.tab.id.as_str()) == active_id);
    let first = others.first()?;
    let order = |id: &str| tabs.iter().position(|tab| tab.id == id);
    let mark = left.filter(|left| current.is_empty() && Some(left.tab_id.as_str()) == active_id);
    let from = match (current.first(), mark) {
        (Some(current), _) => (current.kind.rank(), order(&current.tab.id)),
        (None, Some(mark)) => (mark.kind.rank(), order(&mark.tab_id)),
        (None, None) => return Some(first.clone()),
    };
    if let Some(mark) = mark.filter(|_| from.0 > 0) {
        let new = |entry: &&AttentionEntry| {
            entry.kind.is_waiting()
                && open_request_ids(&entry.tab)
                    .iter()
                    .any(|id| !mark.asked.contains(&asked_key(&entry.tab, id)))
        };
        if let Some(fresh) = others.iter().find(new) {
            return Some(fresh.clone());
        }
    }
    let after = others
        .iter()
        .find(|entry| (entry.kind.rank(), order(&entry.tab.id)) > from);
    Some(after.unwrap_or(first).clone())
}
