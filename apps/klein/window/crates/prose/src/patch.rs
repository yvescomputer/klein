//! Unified patches as rows.

use std::ops::Range;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum DiffKind {
    Add,
    Del,
    Context,
    Hunk,
    Meta,
}

#[derive(Clone, PartialEq, Eq, Debug)]
pub struct DiffLine {
    pub kind: DiffKind,
    pub text: String,
    pub old: Option<u32>,
    pub new: Option<u32>,
}

/// `@@ -a,b +c,d`: the two numbers of each side, and what is left of the line.
fn positions(line: &str) -> Option<([(u32, Option<u32>); 2], &str)> {
    fn number(text: &str) -> Option<(u32, &str)> {
        let end = text.find(|char: char| !char.is_ascii_digit()).unwrap_or(text.len());
        Some((text[..end].parse().ok()?, &text[end..]))
    }
    fn side(text: &str) -> Option<((u32, Option<u32>), &str)> {
        let (start, rest) = number(text)?;
        match rest.strip_prefix(',').and_then(number) {
            Some((count, rest)) => Some(((start, Some(count)), rest)),
            None => Some(((start, None), rest)),
        }
    }
    let (old, rest) = side(line.strip_prefix("@@ -")?)?;
    let (new, rest) = side(rest.strip_prefix(" +")?)?;
    Some(([old, new], rest))
}

/// A unified patch as numbered rows, headers dropped. A git patch over several files reads as one run.
pub fn parse_patch(patch: &str) -> Vec<DiffLine> {
    let (mut lines, mut old, mut new, mut inside) = (Vec::new(), 0, 0, false);
    for line in patch.split('\n') {
        if let Some(([(from_old, _), (from_new, _)], rest)) = positions(line)
            && rest.starts_with(" @@")
        {
            (old, new, inside) = (from_old, from_new, true);
            lines.push(DiffLine { kind: DiffKind::Hunk, text: line.to_owned(), old: None, new: None });
            continue;
        }
        if line.starts_with("diff ") {
            inside = false;
            continue;
        }
        let Some(first) = line.chars().next().filter(|_| inside) else { continue };
        let mut add = |kind, skip: usize, old, new| lines.push(DiffLine { kind, text: line.get(skip..).unwrap_or("").to_owned(), old, new });
        match first {
            '+' => {
                add(DiffKind::Add, 1, None, Some(new));
                new += 1;
            }
            '-' => {
                add(DiffKind::Del, 1, Some(old), None);
                old += 1;
            }
            ' ' => {
                add(DiffKind::Context, 1, Some(old), Some(new));
                (old, new) = (old + 1, new + 1);
            }
            '\\' => add(DiffKind::Meta, 2, None, None),
            _ => {}
        }
    }
    lines
}

/// Whether a patch's hunks say where they are. One made from the text before and after an edit claims line 1 (or 0) for every
/// hunk; a real one that starts at the top loses nothing by being read the same way. A whole new file, or one the patch
/// deletes, is the exception: its hunk does span the file from line 1.
pub fn patch_has_positions(patch: &str) -> bool {
    let hunks = patch.split('\n').filter(|line| line.starts_with("@@ -")).filter_map(positions);
    let mut deleted = None;
    for ([old, new], _) in hunks {
        if old.0 > 1 || new.0 > 1 || old == (0, Some(0)) && new.0 == 1 {
            return true;
        }
        if new == (0, Some(0)) && *deleted.get_or_insert_with(|| patch.split('\n').any(|line| line == "+++ /dev/null")) {
            return true;
        }
    }
    false
}

/// What a patch's header says that no hunk shows: a mode change, a rename with nothing else to it, an empty file coming or
/// going.
pub fn patch_note(patch: &str) -> Option<String> {
    let hunks = if patch.starts_with("@@") { Some(0) } else { patch.find("\n@@").map(|at| at + 1) };
    let header = &patch[..hunks.unwrap_or(patch.len())];
    let word = |after: &str| -> Option<&str> { header.split('\n').find_map(|line| line.strip_prefix(after)?.split_whitespace().next()) };
    if let (Some(old), Some(new)) = (word("old mode "), word("new mode ")) {
        let runs = |mode| i64::from_str_radix(mode, 8).is_ok_and(|mode: i64| mode & 0o111 != 0);
        let change = match (runs(old), runs(new)) {
            (false, true) => " (now executable)",
            (true, false) => " (no longer executable)",
            _ => "",
        };
        return Some(format!("Mode changed {old} → {new}{change}."));
    }
    if hunks.is_some() {
        return None;
    }
    if let Some(from) = header.split('\n').find_map(|line| line.strip_prefix("rename from ").filter(|from| !from.is_empty())) {
        return Some(format!("Renamed from {from}; contents unchanged."));
    }
    let any = |start: &str, whole: &str| header.split('\n').any(|line| line.starts_with(start) || line == whole);
    if any("new file mode", "--- /dev/null") {
        return Some("Empty file added.".to_owned());
    }
    any("deleted file mode", "+++ /dev/null").then(|| "Empty file deleted.".to_owned())
}

/// The lines of a patch as `DiffView` draws them, for finding text in them.
pub fn patch_search_text(patch: &str) -> String {
    let lines = parse_patch(patch);
    let rows = lines.iter().filter(|line| line.kind != DiffKind::Hunk);
    rows.map(|line| if line.text.is_empty() { " " } else { &line.text }).collect::<Vec<_>>().join("\n")
}

/// Rows that are drawn as one: between two hunk headers, but never more than this many.
const TOGETHER: usize = 50;
pub(crate) fn runs(lines: &[DiffLine]) -> Vec<Range<usize>> {
    let mut all: Vec<Range<usize>> = Vec::new();
    for (at, line) in lines.iter().enumerate() {
        match all.last_mut() {
            Some(run) if line.kind != DiffKind::Hunk && lines[run.start].kind != DiffKind::Hunk && run.len() < TOGETHER => run.end = at + 1,
            _ => all.push(at..at + 1),
        }
    }
    all
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn real_positions_from_made_up_ones() {
        assert!(!patch_has_positions("--- a\n+++ a\n@@ -1,2 +1,3 @@\n-x\n+y"));
        assert!(patch_has_positions("@@ -0,0 +1,2 @@\n+x\n+y"));
        assert!(!patch_has_positions("--- a\n+++ a\n@@ -1,2 +0,0 @@\n-x\n-y"));
        assert!(patch_has_positions("--- a\n+++ /dev/null\n@@ -1,2 +0,0 @@\n-x\n-y"));
        assert!(patch_has_positions("@@ -1,2 +1,2 @@\n-x\n+y\n@@ -40,1 +40,1 @@\n-a\n+b"));
    }

    #[test]
    fn what_a_patch_without_hunks_changed() {
        let note = |rest: &str| patch_note(&format!("diff --git a/run.sh b/run.sh\n{rest}"));
        assert_eq!(note("old mode 100644\nnew mode 100755\n").unwrap(), "Mode changed 100644 → 100755 (now executable).");
        assert_eq!(note("old mode 100755\nnew mode 100644\n@@ -1 +1 @@\n-a\n+b\n").unwrap(), "Mode changed 100755 → 100644 (no longer executable).");
        assert_eq!(note("similarity index 100%\nrename from old.sh\nrename to run.sh\n").unwrap(), "Renamed from old.sh; contents unchanged.");
        assert_eq!(note("new file mode 100644\nindex 0000000..e69de29\n").unwrap(), "Empty file added.");
        assert_eq!(patch_note("--- /dev/null\n+++ __init__.py").unwrap(), "Empty file added.");
        assert_eq!(note("index 1..2 100644\n--- a/run.sh\n+++ b/run.sh\n@@ -1 +1 @@\n-a\n+b\n"), None);
    }

    #[test]
    fn a_large_patch() {
        let mut patch = "diff --git a/src/big.ts b/src/big.ts\n--- a/src/big.ts\n+++ b/src/big.ts\n".to_owned();
        for hunk in 0..200 {
            patch += &format!("@@ -{0},50 +{0},50 @@ function block{hunk}()\n", hunk * 100 + 1);
            patch += &" const same = computeValue();\n".repeat(30);
            patch += &"-const old = legacyCall();\n".repeat(35);
            patch += &"+const new = fastCall();\n".repeat(35);
        }
        assert_eq!(parse_patch(&patch).len(), 200 * 101);
        assert!(patch_has_positions(&patch));
        assert_eq!(patch_note(&patch), None);
    }

    #[test]
    fn a_line_to_find_for_each_row() {
        let patch = "@@ -1,3 +1,3 @@\n a\n-b\n+c\n \n@@ -9 +9 @@\n-x\n+y";
        assert_eq!(patch_search_text(patch), "a\nb\nc\n \nx\ny");
        let rows = parse_patch(patch);
        assert_eq!((rows[1].old, rows[1].new, rows[3].new, rows[6].old), (Some(1), Some(1), Some(2), Some(9)));
    }
}
