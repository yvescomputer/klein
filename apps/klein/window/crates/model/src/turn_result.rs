//! `turn-result.ts`: what a finished turn left behind, read from its recorded work rather than its reply.

use klein_wire::{
    CutTests, RunStatus, TestCounts, TimelineItemSubagentAgentKind as AgentKind, ToolKind,
};
use std::collections::HashSet;
use std::sync::{Arc, LazyLock};

use crate::js::{self, re};
use crate::reveal;
use crate::shared::checks::{TestResult, test_result};
use crate::timeline::{Item, SubagentItem, Timeline, TimelineItem, ToolItem};
use crate::weak::WeakMap;
use crate::workgroups::{TimelineRow, TurnBlock, TurnHead, change_paths, input_string};

/// The last test run of a turn, and where in its work it is.
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestRun {
    pub outcome: CutTests,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counts: Option<TestCounts>,
    /// Files were edited after it, so it says nothing about how they are now.
    pub stale: bool,
    /// The call that ran them.
    pub item_id: String,
    /// The folds it sits behind inside the turn, outermost first.
    pub chain: Vec<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tests {
    Passed,
    Failed,
    Run,
    /// They passed, but files changed after.
    Edited,
}

impl Tests {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Passed => "passed",
            Self::Failed => "failed",
            Self::Run => "run",
            Self::Edited => "edited",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Passed => "tests passed",
            Self::Failed => "tests failed",
            Self::Run => "tests run",
            Self::Edited => "edited since tests passed",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TurnResult {
    pub files: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tests: Option<Tests>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub run: Option<TestRun>,
    /// Every step was on record, so having seen no test run means something.
    pub complete: bool,
    /// Files the agents' own edits went to: what is known before the turn's changes are counted.
    pub edited: usize,
}

/// Whether two agents were at work at the same time.
fn overlap(a: &SubagentItem, b: &SubagentItem) -> bool {
    a.started_at < b.ended_at.unwrap_or(f64::INFINITY)
        && b.started_at < a.ended_at.unwrap_or(f64::INFINITY)
}

/// A call's test run, read once: a working turn asks again for every step it takes.
fn tests_of(item: &Item, tool: &ToolItem) -> Option<TestResult> {
    static READ: LazyLock<WeakMap<TimelineItem, Option<TestResult>>> = LazyLock::new(WeakMap::new);
    READ.get(item).unwrap_or_else(|| {
        let result = test_result(&tool.input, &tool.output, &tool.status);
        READ.set(item, result.clone());
        result
    })
}

#[derive(Default)]
struct Reader<'a> {
    files: usize,
    run: Option<TestRun>,
    calls: usize,
    elsewhere: bool,
    runner: Option<&'a SubagentItem>,
    edited: HashSet<&'a str>,
    /// Agents that edited files: what they did beside others has no order to go by.
    editors: Vec<&'a SubagentItem>,
}

impl<'a> Reader<'a> {
    fn row(&mut self, row: &'a TimelineRow, chain: &[String]) {
        match row {
            TimelineRow::Group(group) => {
                let inside = [chain, &[reveal::group(&group.id)]].concat();
                for entry in &group.entries {
                    self.item(entry, &inside, None);
                }
            }
            TimelineRow::Item(item) => self.item(item, chain, None),
            TimelineRow::Repeated(_) => {}
        }
    }

    fn item(&mut self, item: &'a Item, chain: &[String], agent: Option<&'a SubagentItem>) {
        match &**item {
            TimelineItem::Changes(card) if card.reverted != Some(true) => {
                self.files = card.files.len() + card.more.unwrap_or_default() as usize;
            }
            TimelineItem::Tool(tool) => self.tool(item, tool, chain, agent),
            TimelineItem::Subagent(card) => {
                // A background command, a workflow and a Klein thread don't tell all they did here, and a thread's
                // edits may be in a checkout of its own.
                self.elsewhere |= card.agent_kind.is_some() || card.items.is_empty();
                if card.agent_kind == Some(AgentKind::Thread) {
                    return;
                }
                let inside = [chain, &[reveal::agent(&card.id)]].concat();
                // Its card folds runs of calls into groups, as group_timeline does.
                let mut grouped: Option<Vec<String>> = None;
                for step in card.items.iter() {
                    match &**step {
                        TimelineItem::Tool(tool) if grouped.is_none() => {
                            let group = reveal::group(&format!("group-{}", tool.id));
                            grouped = Some([&inside[..], &[group]].concat());
                        }
                        TimelineItem::Tool(_) | TimelineItem::Reasoning(_) => {}
                        _ => grouped = None,
                    }
                    self.item(step, grouped.as_ref().unwrap_or(&inside), Some(card));
                }
            }
            _ => {}
        }
    }

    fn tool(
        &mut self,
        item: &'a Item,
        tool: &'a ToolItem,
        chain: &[String],
        agent: Option<&'a SubagentItem>,
    ) {
        self.calls += 1;
        if tool.tool_kind == ToolKind::FileEdit {
            if tool.status != RunStatus::Success {
                return;
            }
            let paths = change_paths(tool);
            if paths.is_empty() {
                let named = input_string(&tool.input, &["path", "file_path", "notebook_path"]);
                // A list of paths is joined, which is no slice of the call; the call itself stands for it.
                let path = match named {
                    Some(std::borrow::Cow::Borrowed(path)) => path,
                    Some(std::borrow::Cow::Owned(_)) => &tool.id,
                    None => tool.title.as_deref().unwrap_or(&tool.id),
                };
                self.edited.insert(path);
            } else {
                self.edited.extend(paths);
            }
            if let Some(agent) = agent
                && !self
                    .editors
                    .iter()
                    .any(|editor| std::ptr::eq(*editor, agent))
            {
                self.editors.push(agent);
            }
            if let Some(run) = &mut self.run {
                run.stale = true;
            }
            return;
        }
        if tool.tool_kind != ToolKind::Shell {
            return;
        }
        // A cut command was looked at while it was whole.
        let tests = match &tool.cut {
            None => tests_of(item, tool),
            Some(cut) => cut.tests.clone().map(|outcome| TestResult {
                outcome,
                counts: cut.test_counts.clone(),
            }),
        };
        let Some(TestResult { outcome, counts }) = tests else {
            return;
        };
        let chain = [chain, &[reveal::tool(&tool.id)]].concat();
        self.run = Some(TestRun {
            outcome,
            counts,
            stale: false,
            item_id: tool.id.clone(),
            chain,
        });
        self.runner = agent;
    }

    fn result(mut self) -> TurnResult {
        // An agent editing beside the tests may have done so before or after them.
        if let Some(run) = self
            .run
            .as_mut()
            .filter(|run| run.outcome == CutTests::Passed && !run.stale)
        {
            run.stale = self.editors.iter().any(|agent| {
                !self
                    .runner
                    .is_some_and(|runner| std::ptr::eq(runner, *agent))
                    && (agent.background == Some(true)
                        || agent.status == RunStatus::Running
                        || self.runner.is_some_and(|runner| overlap(agent, runner)))
            });
        }
        let tests = self.run.as_ref().map(|run| match run.outcome {
            CutTests::Passed if run.stale => Tests::Edited,
            CutTests::Passed => Tests::Passed,
            CutTests::Failed => Tests::Failed,
            _ => Tests::Run,
        });
        TurnResult {
            files: self.files,
            tests,
            complete: self.calls > 0 && !self.elsewhere,
            edited: self.edited.len(),
            run: self.run,
        }
    }
}

pub fn turn_result(rows: &[TimelineRow]) -> TurnResult {
    let mut reader = Reader::default();
    for row in rows {
        reader.row(row, &[]);
    }
    reader.result()
}

/// The same from items that weren't grouped.
pub fn items_result(items: &[Item]) -> TurnResult {
    let mut reader = Reader::default();
    for item in items {
        reader.item(item, &[], None);
    }
    reader.result()
}

/// The result of the turn a block ends, with what was done before prompts were steered into it.
pub fn block_result(
    work: &[TimelineRow],
    earlier: &[Arc<TurnBlock>],
    user: Option<&TurnHead>,
) -> TurnResult {
    let fold = |by: Option<&TurnHead>| {
        by.map(|by| reveal::turn(by.id()))
            .into_iter()
            .collect::<Vec<_>>()
    };
    let mut reader = Reader::default();
    for block in earlier {
        let chain = fold(block.user.as_ref());
        for row in &block.work {
            reader.row(row, &chain);
        }
    }
    let chain = fold(user);
    for row in work {
        reader.row(row, &chain);
    }
    reader.result()
}

/// "4 files", with one file told from several.
pub(crate) fn file_count(files: usize) -> String {
    format!("{files} {}", if files == 1 { "file" } else { "files" })
}

/// "4 files \u{b7} tests passed", or `None` when there's nothing to report.
pub fn result_label(files: usize, tests: Option<Tests>) -> Option<String> {
    let parts: Vec<String> = (files > 0)
        .then(|| file_count(files))
        .into_iter()
        .chain(tests.map(|tests| tests.label().to_owned()))
        .collect();
    (!parts.is_empty()).then(|| parts.join(" \u{b7} "))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Tone {
    /// Only for a result that still holds, as is `Bad`.
    Good,
    Bad,
    Stale,
    Unknown,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestFact {
    pub text: String,
    pub tone: Tone,
    /// What the words rest on, for the tooltip.
    pub why: &'static str,
}

/// A test run in a few words, claiming no more than it showed.
pub fn test_fact(run: &TestRun) -> TestFact {
    let tests = |count: f64| {
        format!(
            "{} {}",
            js::number(count),
            if count == 1.0 { "test" } else { "tests" }
        )
    };
    let (what, failed) = match (&run.outcome, &run.counts) {
        (CutTests::Failed, None) => ("Tests failed".to_owned(), true),
        (CutTests::Failed, Some(counts)) => (
            format!(
                "{} of {} failed",
                js::number(counts.failed),
                tests(counts.passed + counts.failed)
            ),
            true,
        ),
        (CutTests::Passed, None) => ("Tests passed".to_owned(), false),
        (CutTests::Passed, Some(counts)) => (format!("{} passed", tests(counts.passed)), false),
        _ => {
            return TestFact {
                text: "Tests ran, result unclear".to_owned(),
                tone: Tone::Unknown,
                why: "The command didn't report whether the tests passed. Its output may say.",
            };
        }
    };
    match (run.stale, failed) {
        (true, _) => TestFact {
            text: format!("{what} before the last edits"),
            tone: Tone::Stale,
            why: if failed {
                "Files were edited after this run, and the tests weren't run again."
            } else {
                "Files were edited after, or while, these tests ran. They weren't run again."
            },
        },
        (false, true) => TestFact {
            text: what,
            tone: Tone::Bad,
            why: "The last test run of this turn failed.",
        },
        (false, false) => TestFact {
            text: what,
            tone: Tone::Good,
            why: "The last test run of this turn passed, and Klein saw no edits after it.",
        },
    }
}

/// The same words inside a line.
pub fn test_fact_inline(run: &TestRun) -> String {
    let text = test_fact(run).text;
    let mut chars = text.chars();
    chars
        .next()
        .map(|first| first.to_lowercase().chain(chars).collect())
        .unwrap_or_default()
}

/// Whether changed files include any a test could have been run for, rather than only text and pictures.
pub fn wants_tests<S: AsRef<str>>(paths: &[S]) -> bool {
    let untested = re!(
        r"(?i)(?:\.(?:md|mdx|markdown|txt|rst|adoc|csv|pdf|png|jpe?g|gif|webp|avif|svg|ico|mp4|webm|docx?|xlsx?|pptx?)|(?:^|/)(?:LICENSE|NOTICE|\.gitignore))$"
    );
    paths.iter().any(|path| !untested.is_match(path.as_ref()))
}

/// The items after the last prompt.
pub(crate) fn last_turn(items: &Timeline) -> &[Item] {
    let from = items
        .iter()
        .rposition(|item| item.user().is_some())
        .map_or(0, |at| at + 1);
    &items[from..]
}

/// The last turn's result in words, read once per state: the sidebar asks for it on every frame.
pub fn last_result_label(items: &Timeline) -> Option<&str> {
    let read = || {
        let result = items_result(last_turn(items));
        result_label(result.files, result.tests)
    };
    items.inner().last_result_label.get_or_init(read).as_deref()
}
