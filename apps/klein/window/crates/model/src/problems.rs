//! `problems.ts`: what went wrong, read from an agent's error, and what is known about it. The words are the agent's own
//! and change with its releases, so anything not recognised stays `None` and is shown as it came.

use klein_wire::{RateLimit, RunStatus, ToolKind, UsageWindow};
use std::collections::HashSet;

use crate::composer_extras::{reset_label_at, window_name};
use crate::items::TimelineItem;
use crate::js::{self, re};
use crate::plan_limits::{agent_limit, model_limit};
use crate::workgroups::{
    PathBase, TimelineRow, TurnBlock, change_paths, current_step, entry_action, pluralize,
    tool_detail,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Problem {
    Install,
    SignIn,
    Model,
    Limit,
    Credits,
    Context,
    Busy,
    Network,
    Server,
}

impl Problem {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Install => "install",
            Self::SignIn => "sign-in",
            Self::Model => "model",
            Self::Limit => "limit",
            Self::Credits => "credits",
            Self::Context => "context",
            Self::Busy => "busy",
            Self::Network => "network",
            Self::Server => "server",
        }
    }
}

/// Codes the agents and klein-kit give; each is more certain than the words beside it.
fn code_problem(code: &str) -> Option<Problem> {
    Some(match code {
        "provider_not_installed" => Problem::Install,
        "provider_not_authenticated"
        | "authentication_failed"
        | "authentication_error"
        | "not_authenticated"
        | "unauthorized"
        | "invalid_api_key" => Problem::SignIn,
        "model_not_found" => Problem::Model,
        "usagelimitexceeded" | "quota_exceeded" => Problem::Limit,
        "billing_error" | "insufficient_quota" => Problem::Credits,
        "contextwindowexceeded" | "context_length_exceeded" => Problem::Context,
        "serveroverloaded" | "overloaded" | "overloaded_error" => Problem::Busy,
        "httpconnectionfailed"
        | "responsestreamconnectionfailed"
        | "responsestreamdisconnected" => Problem::Network,
        _ => return None,
    })
}

/// In order: a model an account can't use can also be a 403, and a spent plan a 429.
fn said_problem(message: &str) -> Option<Problem> {
    let words = [
        (Problem::Install, re!(r"(?i)^\w+ is not installed\b")),
        (
            Problem::Model,
            re!(
                r"(?i)issue with the selected model|model\b.{0,80}\b(?:does not exist|doesn't exist|is not supported|isn't supported|not available|not found|requires a newer version)|(?:unknown|invalid|unsupported) model\b|cannot use this model|model not found"
            ),
        ),
        (
            Problem::Credits,
            re!(
                r"(?i)credit balance.{0,15}too low|out of credits|insufficient[_ ](?:quota|credits|funds|balance)"
            ),
        ),
        (
            Problem::Limit,
            re!(
                r"(?i)usage limit|you.ve hit your\b.{0,30}\blimit|(?:5-hour|weekly|daily|monthly|session) limit|quota (?:exceeded|exhausted)|exceeded.{0,30}\b(?:usage|quota)|out of (?:extra )?usage|resource.{0,20}exhausted"
            ),
        ),
        (
            Problem::SignIn,
            re!(
                r"(?i)not (?:signed|logged) in|not authenticated|authentication (?:required|failed)|(?:invalid|incorrect|missing) (?:api[ _-]?key|credentials|bearer token)|please (?:log|sign) in|please run /login|no (?:api[ _-]key|credentials)|(?:oauth |access |refresh )token (?:has |is )?(?:expired|revoked|invalid)|\b401 unauthorized\b"
            ),
        ),
        (
            Problem::Context,
            re!(
                r"(?i)prompt is too long|context (?:window|length).{0,40}(?:exceed|full|ran out|too long)|(?:exceed|ran out of).{0,40}context"
            ),
        ),
        (
            Problem::Busy,
            re!(
                r"(?i)rate[ _-]?limit|too many requests|overloaded|service unavailable|at capacity|\b(?:429|529|503)\b"
            ),
        ),
        (
            Problem::Network,
            re!(
                r"(?i)fetch failed|network error|connection error|unable to connect|error sending request|stream disconnected|\b(?:ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENETUNREACH)\b"
            ),
        ),
    ];
    words
        .iter()
        .find(|(_, words)| words.is_match(message))
        .map(|(problem, _)| *problem)
}

pub fn problem_of(message: &str, code: Option<&str>) -> Option<Problem> {
    let code = code.unwrap_or_default().to_lowercase();
    // Codes that cover several causes, for when the words don't say which.
    let loose = [
        "rate_limit",
        "rate_limit_error",
        "rate_limit_exceeded",
        "server_error",
        "internalservererror",
    ];
    code_problem(&code)
        .or_else(|| said_problem(message))
        .or_else(|| loose.contains(&code.as_str()).then_some(Problem::Busy))
}

/// The same for a chat that didn't start, or a message that didn't go out. On a server (`offline` says whether it is
/// away), not reaching it comes before anything about the agent there.
pub fn start_problem(message: &str, server: Option<bool>) -> Option<Problem> {
    let problem = problem_of(message, None);
    let Some(offline) = server else {
        return problem;
    };
    let lost = re!(r"(?i)rejected the token|connection (?:lost|closed)");
    if problem == Some(Problem::Network) || lost.is_match(message) {
        return Some(Problem::Server);
    }
    problem.or(offline.then_some(Problem::Server))
}

/// Short enough to be the line itself, rather than wait behind one.
pub fn is_brief(message: &str) -> bool {
    let text = js::trim(message);
    js::length(text) <= 140 && !text.contains('\n')
}

/// When a limit frees again as the agent put it, for when it is only in its words: "resets 3pm".
pub fn said_reset(message: &str) -> Option<String> {
    let at = re!(r"(?i)\bresets?\s+(?:(?:at|in|on)\s+)?(?:[ap]\.m\b|[^.\n·|]){1,40}")
        .find(message)
        .or_else(|| {
            re!(r"(?i)\btry again (?:at|in|on)\s+(?:[ap]\.m\b|[^.\n·|]){1,40}").find(message)
        })?
        .as_str();
    // A number or a day is in every time; "reset your password" has neither.
    let time = re!(r"(?i)\d|tomorrow|(?:mon|tues|wednes|thurs|fri|satur|sun)day");
    time.is_match(at).then(|| js::trim(at).to_owned())
}

/// The limit that is used up, in words, and when it frees again where that's known.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct SpentLimit {
    pub name: String,
    /// "resets in 2h"; absent when the agent didn't say.
    pub resets: Option<String>,
    /// Its reset time has gone by, so it should be free again.
    pub passed: bool,
}

const SPENT: f64 = 99.5;

/// One model's own window: a full one says nothing about the others.
fn others_model(name: &str, model: Option<&str>) -> bool {
    let own = name
        .strip_prefix("seven_day_")
        .filter(|own| ["opus", "sonnet", "haiku", "fable"].contains(own));
    own.is_some_and(|own| !model.unwrap_or_default().to_lowercase().contains(own))
}

/// The spent limit a chat waits for: what its own agent reported, else the account's plan. With several used up, the one
/// that frees last.
pub fn spent_limit(
    reported: &[RateLimit],
    plan: &[UsageWindow],
    model: Option<&str>,
    now: f64,
) -> Option<SpentLimit> {
    struct Spent {
        name: String,
        at: f64,
        resets: Option<String>,
    }
    let mut spent: Vec<Spent> = reported
        .iter()
        .filter(|limit| {
            limit.used_percent.unwrap_or(0.0) >= SPENT && !others_model(&limit.name, model)
        })
        .map(|limit| Spent {
            name: window_name(limit),
            at: limit.resets_at.unwrap_or(0.0),
            resets: reset_label_at(limit, now),
        })
        .collect();
    if spent.is_empty() {
        let planned = [
            agent_limit(plan),
            model.and_then(|model| model_limit(plan, model)),
        ];
        spent = planned
            .into_iter()
            .flatten()
            .filter(|window| window.used_percent >= SPENT)
            .map(|window| {
                let limit = RateLimit {
                    name: window.id.clone(),
                    resets_at: window.resets_at,
                    ..RateLimit::default()
                };
                Spent {
                    name: window.label.clone(),
                    at: window.resets_at.unwrap_or(0.0),
                    resets: reset_label_at(&limit, now),
                }
            })
            .collect();
    }
    // One that has reset since isn't what the chat waits for.
    let holding = spent
        .iter()
        .filter(|limit| limit.at == 0.0 || limit.resets.is_some());
    let last = holding.reduce(|last, limit| if limit.at > last.at { limit } else { last });
    if let Some(last) = last {
        return Some(SpentLimit {
            name: last.name.clone(),
            resets: last.resets.clone(),
            passed: false,
        });
    }
    spent.first().map(|limit| SpentLimit {
        name: limit.name.clone(),
        resets: None,
        passed: true,
    })
}

/// What a failed turn did before it failed, as far as its steps show: a retry sends the whole message again, over these.
pub fn work_before(rows: &[TimelineRow]) -> Option<String> {
    let mut files: HashSet<String> = HashSet::new();
    let mut commands = 0;
    let entries = rows.iter().flat_map(|row| match row.group() {
        Some(group) => group.entries.iter().collect::<Vec<_>>(),
        None => row.item().into_iter().collect(),
    });
    for entry in entries {
        let TimelineItem::Tool(tool) = &**entry else {
            continue;
        };
        if tool.tool_kind == ToolKind::FileEdit && tool.status == RunStatus::Success {
            let paths = change_paths(tool);
            if paths.is_empty() {
                files.insert(tool_detail(tool, &PathBase::default()));
            }
            files.extend(paths.into_iter().map(str::to_owned));
        } else if tool.tool_kind == ToolKind::Shell && tool.status != RunStatus::Running {
            commands += 1;
        }
    }
    let did = [(files.len(), "file change"), (commands, "command")];
    let did: Vec<String> = did
        .iter()
        .filter(|(count, _)| *count > 0)
        .map(|(count, of)| pluralize(*count, of))
        .collect();
    (!did.is_empty()).then(|| did.join(" and "))
}

/// The last thing seen of a turn whose computer went out of reach; `None` when none was running.
pub fn last_seen(turn: Option<&TurnBlock>, base: &PathBase) -> Option<String> {
    let turn = turn.filter(|turn| {
        turn.origin()
            .is_some_and(|origin| origin.turn_ended_at.is_none())
    })?;
    let drawn = turn
        .work
        .iter()
        .chain(&turn.tail)
        .filter(|row| !matches!(row.kind(), "notice" | "plan"));
    let rows: Vec<TimelineRow> = drawn.cloned().collect();
    if let Some(step) = current_step(&rows, base) {
        return Some(step);
    }
    let row = rows.last()?;
    let entry = row
        .group()
        .map_or_else(|| row.item(), |group| group.entries.last())?;
    let TimelineItem::Tool(tool) = &**entry else {
        return None;
    };
    let detail = tool_detail(tool, base);
    let said = [
        entry_action(tool),
        detail.split('\n').next().unwrap_or_default().to_owned(),
    ];
    Some(
        said.into_iter()
            .filter(|part| !part.is_empty())
            .collect::<Vec<_>>()
            .join(" "),
    )
}
