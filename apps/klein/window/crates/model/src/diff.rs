//! `diff.tsx`: a unified patch as the lines a diff draws.

use serde::Serialize;

use crate::js::re;

/// Files of a turn's changes card drawn at most.
pub const MAX_ROWS: usize = 400;

/// Lines rendered per file before a "show more"; a huge diff should not stall the thread.
pub const LINE_BUDGET: usize = 1_200;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum LineKind {
    Hunk,
    Add,
    Del,
    Ctx,
    Meta,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffLine<'a> {
    pub kind: LineKind,
    pub text: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub old_no: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub new_no: Option<u64>,
}

pub fn parse_patch(patch: &str) -> Vec<DiffLine<'_>> {
    let mut lines = Vec::new();
    let (mut old, mut new, mut in_hunk) = (0, 0, false);
    for line in patch.split('\n') {
        if line.starts_with("@@ ")
            && let Some(hunk) = re!(r"^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@").captures(line)
        {
            old = hunk[1].parse().unwrap_or_default();
            new = hunk[2].parse().unwrap_or_default();
            in_hunk = true;
            lines.push(DiffLine {
                kind: LineKind::Hunk,
                text: line,
                old_no: None,
                new_no: None,
            });
            continue;
        }
        // The next file's header ends the hunk.
        if line.starts_with("diff ") {
            in_hunk = false;
            continue;
        }
        if !in_hunk || line.is_empty() {
            continue;
        }
        let rest = || &line[1..];
        match line.as_bytes()[0] {
            b'+' => {
                lines.push(DiffLine {
                    kind: LineKind::Add,
                    text: rest(),
                    old_no: None,
                    new_no: Some(new),
                });
                new += 1;
            }
            b'-' => {
                lines.push(DiffLine {
                    kind: LineKind::Del,
                    text: rest(),
                    old_no: Some(old),
                    new_no: None,
                });
                old += 1;
            }
            b' ' => {
                lines.push(DiffLine {
                    kind: LineKind::Ctx,
                    text: rest(),
                    old_no: Some(old),
                    new_no: Some(new),
                });
                old += 1;
                new += 1;
            }
            b'\\' => {
                let text = line.get(2..).unwrap_or_default();
                lines.push(DiffLine {
                    kind: LineKind::Meta,
                    text,
                    old_no: None,
                    new_no: None,
                });
            }
            _ => {}
        }
    }
    lines
}

/// Whether a patch's hunks say where they are. One made from an edit's before/after text claims line 1 (or 0) for every
/// hunk; a real one that starts at the top loses nothing by being read the same way. A whole new file (or one the patch
/// deletes) is the exception: its hunk truly spans the file from line 1.
pub fn patch_has_positions(patch: &str) -> bool {
    let header = re!(r"^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))?");
    for hunk in patch.split('\n').filter_map(|line| header.captures(line)) {
        let part = |at: usize| hunk.get(at).map(|found| found.as_str());
        let past_first = |at: usize| {
            part(at).is_some_and(|text| text.parse::<f64>().is_ok_and(|line| line > 1.0))
        };
        if past_first(1) || past_first(3) {
            return true;
        }
        if part(1) == Some("0") && part(2) == Some("0") && part(3) == Some("1") {
            return true;
        }
        if part(3) == Some("0")
            && part(4) == Some("0")
            && re!(r"(?m)^\+\+\+ /dev/null$").is_match(patch)
        {
            return true;
        }
    }
    false
}

/// What a patch's header says that no hunk shows: a mode change, a rename with nothing else to it, an empty file coming
/// or going.
pub fn patch_note(patch: &str) -> Option<String> {
    let hunk = if patch.starts_with("@@") {
        Some(0)
    } else {
        patch.find("\n@@").map(|at| at + 1)
    };
    let header = &patch[..hunk.unwrap_or(patch.len())];
    let said = |pattern: &regex::Regex| pattern.captures(header).map(|found| found[1].to_owned());
    if let (Some(old), Some(new)) = (
        said(re!(r"(?m)^old mode (\S+)")),
        said(re!(r"(?m)^new mode (\S+)")),
    ) {
        let executable = |mode: &str| {
            let digits = mode
                .find(|char: char| !('0'..='7').contains(&char))
                .map_or(mode, |end| &mode[..end]);
            u64::from_str_radix(digits, 8).unwrap_or_default() & 0o111 != 0
        };
        let change = match (executable(&old), executable(&new)) {
            (false, true) => " (now executable)",
            (true, false) => " (no longer executable)",
            _ => "",
        };
        return Some(format!("Mode changed {old} \u{2192} {new}{change}."));
    }
    if hunk.is_some() {
        return None;
    }
    if let Some(from) = said(re!(r"(?m)^rename from (.+)$")) {
        return Some(format!("Renamed from {from}; contents unchanged."));
    }
    if re!(r"(?m)^(?:new file mode|--- /dev/null$)").is_match(header) {
        return Some("Empty file added.".to_owned());
    }
    re!(r"(?m)^(?:deleted file mode|\+\+\+ /dev/null$)")
        .is_match(header)
        .then(|| "Empty file deleted.".to_owned())
}
