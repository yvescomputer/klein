//! `shared/checks.ts`: recognizes a project's own checks (tests, lint, type checks) in the shell commands agents run.
//! It only ever adds an offer or a label. Nothing is blocked because of a command's words.

use klein_wire::{CutTests, PermissionKind, PermissionRequest, RunStatus, TestCounts};
use serde_json::Value;

use crate::js::{self, re};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckKind {
    Test,
    Lint,
    Typecheck,
}

use CheckKind::{Lint, Test, Typecheck};

fn script(name: &str) -> Option<CheckKind> {
    if re!(r"^(?:test|tests)(?::[\w:.-]+)?$").is_match(name) {
        return Some(Test);
    }
    if name == "lint"
        || name
            .strip_prefix("lint:")
            .is_some_and(|rest| !rest.starts_with("fix") && re!(r"^[\w:.-]+$").is_match(rest))
    {
        return Some(Lint);
    }
    matches!(
        name,
        "typecheck" | "type-check" | "check-types" | "check:types" | "tsc"
    )
    .then_some(Typecheck)
}

/// Tools that check, by the words that start their command.
const TOOLS: &[(&str, CheckKind)] = &[
    ("vitest", Test),
    ("jest", Test),
    ("pytest", Test),
    ("python -m pytest", Test),
    ("python3 -m pytest", Test),
    ("uv run pytest", Test),
    ("node --test", Test),
    ("deno test", Test),
    ("go test", Test),
    ("go vet", Lint),
    ("cargo test", Test),
    ("cargo nextest run", Test),
    ("cargo clippy", Lint),
    ("cargo check", Typecheck),
    ("swift test", Test),
    ("dotnet test", Test),
    ("mvn test", Test),
    ("gradle test", Test),
    ("./gradlew test", Test),
    ("make test", Test),
    ("make lint", Lint),
    ("rspec", Test),
    ("bundle exec rspec", Test),
    ("eslint", Lint),
    ("oxlint", Lint),
    ("ruff check", Lint),
    ("mypy", Typecheck),
    ("tsc --noEmit", Typecheck),
];

/// Codex hands over `/usr/bin/zsh -lc 'pnpm test'`; the command is what's inside.
pub fn unwrap_shell(command: &str) -> &str {
    let command = js::trim(command);
    let Some(inner) = re!(r"^(?:/\S*/)?(?:ba|z|da)?sh\s+-l?c\s+([\s\S]+)$").captures(command)
    else {
        return command;
    };
    let inner = js::trim(inner.get(1).map_or("", |inner| inner.as_str()));
    if re!(r"^'[^']*'$").is_match(inner) || re!(r#"^"[^"\\$`]*"$"#).is_match(inner) {
        return js::trim(&inner[1..inner.len() - 1]);
    }
    // One bare word is a whole script; more would be its arguments.
    if re!(r"^[\w./:-]+$").is_match(inner) {
        inner
    } else {
        command
    }
}

/// The check one plain command runs, its flags and all.
fn check_of(command: &str) -> Option<CheckKind> {
    let words: Vec<&str> = js::trim(command)
        .split(js::is_space)
        .filter(|word| !word.is_empty())
        .collect();
    if words
        .iter()
        .any(|word| re!(r"^--(?:fix|write|update|updateSnapshot)(?:=|$)").is_match(word))
    {
        return None;
    }
    match words.first() {
        Some(&("npm" | "pnpm" | "yarn" | "bun")) => {
            let mut at = 1;
            while let Some(word) = words.get(at) {
                if matches!(*word, "--filter" | "-F") {
                    at += 2;
                } else if re!(r"^(?:--filter=\S+|-r|--recursive|-s|--silent|-w)$").is_match(word) {
                    at += 1;
                } else {
                    break;
                }
            }
            match words.get(at) {
                Some(&"run") => at += 1,
                Some(&("exec" | "x")) => return tool_of(&words[at + 1..].join(" ")),
                _ => {}
            }
            script(words.get(at).copied().unwrap_or_default())
        }
        Some(&("npx" | "bunx")) => tool_of(&words[1..].join(" ")),
        _ => tool_of(&words.join(" ")),
    }
}

fn tool_of(command: &str) -> Option<CheckKind> {
    TOOLS
        .iter()
        .find(|(name, _)| {
            command
                .strip_prefix(name)
                .is_some_and(|rest| rest.is_empty() || rest.starts_with(' '))
        })
        .map(|(_, kind)| *kind)
}

/// Also a tool a package manager starts by its own name (`pnpm vitest run`). Approvals go by `check_of`, which
/// leaves those out.
fn check_run(command: &str) -> Option<CheckKind> {
    check_of(command).or_else(|| {
        let found =
            re!(r"^(?:pnpm|yarn|bun)\s+(?:(?:--filter|-F)\s+\S+\s+|--filter=\S+\s+|-\w\s+)*(.+)$")
                .captures(js::trim(command))?;
        let direct = found.get(1)?.as_str();
        if re!(r"\s--(?:fix|write|update)\b").is_match(direct) {
            None
        } else {
            tool_of(direct)
        }
    })
}

/// The command an approval can remember for its project: a single check with no other shell work around it. Matching
/// later is on the whole command, so what the card showed is exactly what runs without asking.
pub fn rememberable_check(request: &PermissionRequest) -> Option<String> {
    if request.kind != PermissionKind::Shell || request.requires_user_interaction == Some(true) {
        return None;
    }
    let command = unwrap_shell(request.command.as_ref()?);
    // Anything a shell does beyond running one program with these arguments.
    if js::length(command) > 300 || command.contains(|char| ";&|<>`$(){}\\\n\r".contains(char)) {
        return None;
    }
    check_of(command).map(|_| command.to_owned())
}

struct Part {
    text: String,
    next: &'static str,
}

/// A command cut at the shell operators outside its quotes, with the operator after each part.
fn parts(command: &str) -> Vec<Part> {
    let mut out = Vec::new();
    let mut text = String::new();
    let mut quote = None;
    let mut chars = command.chars().peekable();
    while let Some(char) = chars.next() {
        if let Some(open) = quote {
            if char == open {
                quote = None;
            }
            text.push(char);
            continue;
        }
        let next = match char {
            '\'' | '"' => {
                quote = Some(char);
                text.push(char);
                continue;
            }
            '\\' => {
                text.push(char);
                text.extend(chars.next());
                continue;
            }
            '|' if chars.next_if_eq(&'|').is_some() => "||",
            '&' if chars.next_if_eq(&'&').is_some() => "&&",
            '|' => "|",
            '&' => "&",
            ';' => ";",
            '\n' => "\n",
            _ => {
                text.push(char);
                continue;
            }
        };
        out.push(Part {
            text: js::trim(&text).to_owned(),
            next,
        });
        text.clear();
    }
    out.push(Part {
        text: js::trim(&text).to_owned(),
        next: "",
    });
    out.retain(|part| !part.text.is_empty());
    out
}

/// How a finished shell command's tests went, or `None` when it ran none. Only claims what the exit status proves:
/// behind a pipe, `;` or `||` another command's status is what came back, and after `&&` a failure may be another
/// step's. Those say "run".
pub fn test_outcome(command: &str, succeeded: bool) -> Option<CutTests> {
    let plain =
        re!(r"\d?>&\d|&>>?\s*\S+|\d?>>?\s*[^\s&|;]+").replace_all(unwrap_shell(command), " ");
    let steps = parts(&plain);
    if !steps.iter().any(|step| check_run(&step.text) == Some(Test)) {
        return None;
    }
    if steps
        .iter()
        .any(|step| !step.next.is_empty() && step.next != "&&")
    {
        return Some(CutTests::Run);
    }
    if succeeded {
        return Some(CutTests::Passed);
    }
    let sure = steps
        .iter()
        .all(|step| check_run(&step.text) == Some(Test) || re!(r"^cd\s").is_match(&step.text));
    Some(if sure {
        CutTests::Failed
    } else {
        CutTests::Run
    })
}

/// The totals in a test run's output, where vitest, jest, pytest, cargo or node's own runner printed them.
pub fn test_counts(output: &str) -> Option<TestCounts> {
    let mut found = false;
    let mut counts = TestCounts::default();
    let plain = re!(r"\x1b\[[0-9;]*m").replace_all(output, "");
    for raw in plain.split('\n') {
        let line = js::trim_end(raw);
        let summary = re!(
            r"^(?:\s*Tests:?\s+\d.*|=*\s*(?:\d+ \w+, )*\d+ \w+ in [\d.]+m?s\b.*|test result: .*|(?:#|\u{2139}) (?:pass|fail) \d+)$"
        );
        if line.len() > 1_200 || js::length(line) > 300 || !summary.is_match(line) {
            continue;
        }
        let count = |pattern: &regex::Regex| {
            let found = pattern.captures(line)?;
            found.get(1).or(found.get(2))?.as_str().parse::<f64>().ok()
        };
        let passed = count(re!(r"(\d+) passed|pass (\d+)"));
        let failed = count(re!(r"(\d+) failed|fail (\d+)"));
        if passed.is_none() && failed.is_none() {
            continue;
        }
        found = true;
        counts.passed += passed.unwrap_or_default();
        counts.failed += failed.unwrap_or_default();
    }
    (found && counts.passed + counts.failed > 0.0).then_some(counts)
}

#[derive(Debug, Clone, PartialEq)]
pub struct TestResult {
    pub outcome: CutTests,
    pub counts: Option<TestCounts>,
}

fn command_of(input: &Value) -> Option<String> {
    match input.get("command")? {
        Value::String(command) => Some(command.clone()),
        Value::Array(parts) => parts
            .iter()
            .map(Value::as_str)
            .collect::<Option<Vec<_>>>()
            .map(|parts| parts.join(" ")),
        _ => None,
    }
}

/// What a finished shell call proves about the tests; `None` when it ran none.
pub fn test_result(input: &Value, output: &str, status: &RunStatus) -> Option<TestResult> {
    if !matches!(status, RunStatus::Success | RunStatus::Error) {
        return None;
    }
    let outcome = test_outcome(&command_of(input)?, *status == RunStatus::Success)?;
    // Sent to the background, the call returned before the tests did.
    if input.get("run_in_background") == Some(&Value::Bool(true)) {
        return Some(TestResult {
            outcome: CutTests::Run,
            counts: None,
        });
    }
    let counts = if outcome == CutTests::Run {
        None
    } else {
        test_counts(output)
    };
    // Totals that say otherwise than the exit status are not repeated.
    let counts = counts.filter(|counts| (counts.failed > 0.0) == (outcome == CutTests::Failed));
    Some(TestResult { outcome, counts })
}

/// What a command checks, however it is wrapped: for saying "Running tests" rather than the script.
pub fn check_in(command: &str) -> Option<CheckKind> {
    let kinds: Vec<_> = parts(unwrap_shell(command))
        .iter()
        .filter_map(|step| check_run(&step.text))
        .collect();
    if kinds.contains(&Test) {
        Some(Test)
    } else {
        kinds.first().copied()
    }
}
