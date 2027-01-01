//! The pure part of `panel-files.tsx`, `panel-shell.tsx` and `panel-launcher.tsx`: the files of a folder as a tree,
//! searching them, and what a surface is called.

use icu_collator::options::{CollatorOptions, Strength};
use icu_collator::preferences::CollationNumericOrdering;
use icu_collator::{Collator, CollatorBorrowed, CollatorPreferences};
use indexmap::IndexMap;
use std::collections::HashSet;
use std::sync::OnceLock;

use crate::js::{self, re};
use crate::panel_surfaces::Surface;

#[derive(Debug, Clone, PartialEq, Default)]
pub struct TreeNode {
    pub name: String,
    pub path: String,
    /// `None` for a file.
    pub children: Option<IndexMap<String, TreeNode>>,
}

pub fn build_tree<'a>(files: impl IntoIterator<Item = &'a str>) -> TreeNode {
    let mut root = TreeNode {
        children: Some(IndexMap::new()),
        ..TreeNode::default()
    };
    for file in files {
        let (mut node, mut end) = (&mut root, 0);
        for name in file.split('/') {
            end += name.len();
            let path = &file[..end];
            end += 1;
            let children = node.children.get_or_insert_default();
            node = children.entry(name.to_owned()).or_insert_with(|| TreeNode {
                name: name.to_owned(),
                path: path.to_owned(),
                children: None,
            });
            if path.len() < file.len() {
                node.children.get_or_insert_default();
            }
        }
    }
    root
}

/// The order of names in a list of files: numbers by their value, and neither case nor accents count.
pub fn compare_names(a: &str, b: &str) -> std::cmp::Ordering {
    static ORDER: OnceLock<CollatorBorrowed<'static>> = OnceLock::new();
    let order = ORDER.get_or_init(|| {
        let mut preferences = CollatorPreferences::default();
        preferences.numeric_ordering = Some(CollationNumericOrdering::True);
        let mut options = CollatorOptions::default();
        options.strength = Some(Strength::Primary);
        Collator::try_new(preferences, options).expect("the root order is compiled in")
    });
    order.compare(a, b)
}

/// A folder's entries as listed: folders first.
pub fn sorted_children(node: &TreeNode) -> Vec<&TreeNode> {
    let mut children: Vec<&TreeNode> = node
        .children
        .iter()
        .flat_map(|children| children.values())
        .collect();
    children.sort_by(|a, b| {
        b.children
            .is_some()
            .cmp(&a.children.is_some())
            .then_with(|| compare_names(&a.name, &b.name))
    });
    children
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VisibleRow<'a> {
    pub node: &'a TreeNode,
    pub level: usize,
    pub position: usize,
    pub siblings: usize,
}

/// The rows of a tree with these folders opened.
pub fn visible_rows<'a>(root: &'a TreeNode, expanded: &HashSet<String>) -> Vec<VisibleRow<'a>> {
    fn visit<'a>(
        parent: &'a TreeNode,
        level: usize,
        expanded: &HashSet<String>,
        rows: &mut Vec<VisibleRow<'a>>,
    ) {
        let children = sorted_children(parent);
        for (index, &node) in children.iter().enumerate() {
            rows.push(VisibleRow {
                node,
                level,
                position: index + 1,
                siblings: children.len(),
            });
            if node.children.is_some() && expanded.contains(&node.path) {
                visit(node, level + 1, expanded, rows);
            }
        }
    }
    let mut rows = Vec::new();
    visit(root, 1, expanded, &mut rows);
    rows
}

/// Paths that hold every letter of the query in order, best (shortest span in the name) first.
pub fn filter_paths<'a>(
    files: impl IntoIterator<Item = &'a str>,
    query: &str,
    limit: usize,
) -> Vec<&'a str> {
    let needle = js::trim(query).to_lowercase();
    if needle.is_empty() {
        return Vec::new();
    }
    let score = |path: &'a str| {
        let lower = path.to_lowercase();
        let rank = match lower.find(&needle) {
            Some(at) => usize::from(at < lower.rfind('/').unwrap_or(0)),
            None => {
                let mut rest = lower.as_str();
                for char in needle.chars() {
                    rest = &rest[rest.find(char)? + char.len_utf8()..];
                }
                2
            }
        };
        Some((rank * 1000 + js::length(path), path))
    };
    let mut scored: Vec<(usize, &str)> = files.into_iter().filter_map(score).collect();
    scored.sort_by_key(|(score, _)| *score);
    scored
        .into_iter()
        .take(limit)
        .map(|(_, path)| path)
        .collect()
}

pub fn file_name(path: &str) -> &str {
    path.rsplit('/')
        .next()
        .filter(|name| !name.is_empty())
        .unwrap_or(path)
}

/// Lower case and without its dot; empty for a name that has none.
pub fn extension(path: &str) -> String {
    let name = path.rsplit('/').next().unwrap_or_default();
    match name.rfind('.') {
        None | Some(0) => String::new(),
        Some(dot) => name[dot + 1..].to_lowercase(),
    }
}

/// The glyph of a file, by its name in `icons/index.ts`.
pub fn file_glyph(path: &str) -> &'static str {
    match extension(path).as_str() {
        "png" | "jpg" | "jpeg" | "gif" | "webp" => "Image",
        "md" | "txt" | "mdx" => "FileText",
        _ => "File",
    }
}

pub fn size_label(bytes: f64) -> String {
    if bytes < 1024.0 {
        format!("{} B", js::number(bytes))
    } else if bytes < 1024.0 * 1024.0 {
        format!("{} KB", js::fixed(bytes / 1024.0, 1))
    } else {
        format!("{} MB", js::fixed(bytes / 1024.0 / 1024.0, 1))
    }
}

/// Whether typed text reads as a web address rather than words.
pub fn looks_like_address(text: &str) -> bool {
    let value = js::trim(text);
    if value.is_empty() || re!(r"\s").is_match(value) {
        return false;
    }
    re!(r"(?i)^https?://").is_match(value)
        || re!(r"(?i)^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?(/|$)").is_match(value)
        || (re!(r"(?i)^[\w-]+(\.[\w-]+)*\.[a-z]{2,}(:\d+)?(/\S*)?$").is_match(value)
            && !re!(r"(?i)\.(tsx?|jsx?|md|json|css|py|rs|go|ya?ml|toml|lock|txt|sh)$")
                .is_match(value))
}

/// What a surface's tab says. The tab of a run of agents says what sort of run it is, where that is known.
pub fn surface_label(surface: &Surface) -> String {
    use crate::panel_surfaces::SingletonKind as Kind;
    match surface {
        Surface::Browser { url, title, .. } => {
            let host = || {
                let url = url::Url::parse(url).ok()?;
                let port = url
                    .port()
                    .map(|port| format!(":{port}"))
                    .unwrap_or_default();
                Some(format!("{}{port}", url.host_str()?))
            };
            let named = title.clone().filter(|title| !title.is_empty());
            named
                .or_else(|| host().filter(|host| !host.is_empty()))
                .unwrap_or_else(|| "New tab".to_owned())
        }
        Surface::File { path, .. } => file_name(path).to_owned(),
        Surface::One(Kind::Review) => "Changes".to_owned(),
        Surface::One(Kind::Run) => "Terminal".to_owned(),
        Surface::One(Kind::Checklist) => "Checklist".to_owned(),
        Surface::One(Kind::Workflow) => "Workflow".to_owned(),
        Surface::One(Kind::Computer) => "Computer".to_owned(),
        Surface::One(Kind::Document) => "Document".to_owned(),
        Surface::One(Kind::Files) => "Files".to_owned(),
    }
}
