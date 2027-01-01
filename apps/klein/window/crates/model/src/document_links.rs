//! `document-links.ts`: the document pane's plumbing that isn't drawing: which links are PDFs and which page they name,
//! the page each file was left on, find-in-document matching, and what "Ask about this" puts in the composer.

use klein_wire::{Prefill, Reference};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};

use crate::js::{self, is_letter_or_number, re};
use crate::shared::visualizations::is_html_path;
use crate::tab::Tab;

/// A document to show. For PDFs, `page` is 1-based.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize)]
pub struct DocumentRequest {
    /// Absolute, `~/`, or relative to the active chat's folder.
    pub path: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub page: Option<u64>,
}

/// A file link for HTML or a PDF: `slides.pdf`, `slides.pdf#page=14`, or `slides.pdf:14` as agents write a line. `None`
/// for anything else, which opens as files always have.
pub fn document_link(link: &str) -> Option<DocumentRequest> {
    let link = js::trim(link);
    if is_html_path(link) {
        return Some(DocumentRequest {
            path: link.to_owned(),
            page: None,
        });
    }
    let found = re!(r"(?i)^((?s:.*)\.pdf)(?:#page=(\d+)|:(\d+))?$").captures(link)?;
    let page = found
        .get(2)
        .or_else(|| found.get(3))
        .and_then(|page| page.as_str().parse().ok());
    Some(DocumentRequest {
        path: found[1].to_owned(),
        page: page.filter(|page| *page >= 1),
    })
}

/// A link with its `#page=N` taken off, for the actions that want the file itself (Copy path, Show in folder).
pub fn without_page(link: &str) -> String {
    re!(r"(?i)(\.pdf)#page=\d+$")
        .replace(link, "$1")
        .into_owned()
}

/// A file link in a reply from another computer, as a path from the folder its chat works in when it is in there.
pub fn remote_path(link: &str, folder: Option<&str>) -> String {
    let windows =
        folder.is_some_and(|folder| re!(r"(?i)^(?:[a-z]:[\\/]|\\\\)").is_match(folder));
    let slashed = |path: &str| if windows { path.replace('\\', "/") } else { path.to_owned() };
    let path = slashed(&re!(r"(.):\d+(?::\d+)?$").replace(&without_page(link), "$1"));
    let root = folder.map(|folder| format!("{}/", slashed(folder).trim_end_matches('/')));
    let inside = root.and_then(|root| {
        let start = path.get(..root.len())?;
        let same = if windows {
            start.to_lowercase() == root.to_lowercase()
        } else {
            start == root
        };
        same.then(|| path[root.len()..].to_owned())
    });
    re!(r"^(?:\./)+")
        .replace(&inside.unwrap_or(path), "")
        .into_owned()
}

/// Whether a path names something that isn't in the folder of its chat.
pub fn is_elsewhere(file: &str) -> bool {
    re!(r"(?i)^(?:~?/|[a-z]:/|\.\./)").is_match(file)
}

/// Whether a file name or path is a PDF.
pub fn is_pdf_path(path: &str) -> bool {
    re!(r"(?i)\.pdf$").is_match(path)
}

/// A PDF mentioned in a prompt, and where, in bytes.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PdfMention {
    pub start: usize,
    pub end: usize,
    pub path: String,
}

/// `@mentions` of PDFs in a sent prompt, as the composer writes them (`@path` or `@"path with spaces"`).
pub fn pdf_mentions(text: &str) -> Vec<PdfMention> {
    let ends = |end: usize| {
        text[end..]
            .chars()
            .next()
            .is_none_or(|next| js::is_space(next) || ",.;:!?)".contains(next))
    };
    let mut found = Vec::new();
    let mut from = 0;
    while let Some(at) = text[from..].find('@').map(|at| at + from) {
        from = at + 1;
        if text[..at]
            .chars()
            .next_back()
            .is_some_and(|before| !js::is_space(before))
        {
            continue;
        }
        let rest = &text[at + 1..];
        let quoted = rest.strip_prefix('"').and_then(|rest| {
            let path = &rest[..rest.find(['"', '\n'])?];
            let end = at + 2 + path.len() + 1;
            let closed = text[..end].ends_with('"');
            (closed && is_pdf_path(path) && path.len() > 4 && ends(end)).then_some((path, end))
        });
        // The longest run of it that ends in ".pdf" where a word may end.
        let bare = || {
            let word = &rest[..rest.find(js::is_space).unwrap_or(rest.len())];
            let mut until = word.len();
            loop {
                let last = word[..until].to_ascii_lowercase().rfind(".pdf")?;
                if last > 0 && ends(at + 1 + last + 4) {
                    return Some((&word[..last + 4], at + 1 + last + 4));
                }
                until = last + 3;
            }
        };
        if let Some((path, end)) = quoted.or_else(bare) {
            found.push(PdfMention {
                start: at,
                end,
                path: path.to_owned(),
            });
            from = end;
        }
    }
    found
}

// ---- text some PDFs encode wrongly --------------------------------------------------------

/// Bytes 0x80 to 0xFF as Mac OS Roman reads them.
const MAC_ROMAN: &str = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»…\u{a0}ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔ\u{f8ff}ÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";

/// Text from a PDF whose fonts say Mac Roman for bytes written as Latin-1 (slides exported from some versions of
/// PowerPoint), where "Während" reads "W‰hrend". When a string shows that pattern its characters are mapped back one
/// for one, so a count of characters into it still holds.
pub fn repair_text(text: &str) -> String {
    // An umlaut or ß read as Mac Roman, inside a word: "W‰hrend", "f¸r", "grˆsser", "‹berblick".
    if !re!("[A-Za-z][‰¸ˆﬂƒ÷]|[‰¸ˆﬂ‹ƒ÷][a-z]").is_match(text) {
        return text.to_owned();
    }
    let latin = |char: char| {
        let byte = MAC_ROMAN.chars().position(|roman| roman == char)?;
        u8::try_from(0x80 + byte).ok().map(char::from)
    };
    text.chars()
        .map(|char| latin(char).unwrap_or(char))
        .collect()
}

// ---- the page each file was left on ------------------------------------------------------

/// Where the places are stored, as JSON.
pub const MEMORY_KEY: &str = "klein.documents";
/// Files remembered; the oldest go first past this.
const MEMORY_LIMIT: usize = 200;

/// How large a page is drawn. `Fit` follows the pane's width.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Zoom {
    Fit,
    Fixed(f64),
}

impl Zoom {
    fn value(self) -> Value {
        match self {
            Self::Fit => "fit".into(),
            Self::Fixed(zoom) => crate::items::to_value(&zoom),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DocumentPlace {
    pub page: u64,
    pub zoom: Zoom,
}

fn read_memory(stored: Option<&str>) -> Map<String, Value> {
    match stored.and_then(|stored| serde_json::from_str(stored).ok()) {
        Some(Value::Object(memory)) => memory,
        _ => Map::new(),
    }
}

/// The newest of them, newest first.
fn write_memory(memory: Map<String, Value>) -> String {
    let at = |value: &Value| value.get("at").and_then(Value::as_f64).unwrap_or(0.0);
    let mut kept: Vec<(String, Value)> = memory.into_iter().collect();
    kept.sort_by(|(_, a), (_, b)| at(b).total_cmp(&at(a)));
    kept.truncate(MEMORY_LIMIT);
    Value::Object(kept.into_iter().collect()).to_string()
}

/// Where `path` was left last time, if it was opened before.
pub fn recall_place(path: &str, stored: Option<&str>) -> Option<DocumentPlace> {
    let memory = read_memory(stored);
    let place = memory.get(path)?;
    let page = place
        .get("page")?
        .as_f64()
        .filter(|page| *page >= 1.0 && page.fract() == 0.0)?;
    let zoom = place
        .get("zoom")
        .and_then(Value::as_f64)
        .filter(|zoom| (ZOOM_MIN..=ZOOM_MAX).contains(zoom));
    Some(DocumentPlace {
        page: page as u64,
        zoom: zoom.map_or(Zoom::Fit, Zoom::Fixed),
    })
}

/// What to store once `path` was left at `place`.
pub fn remember_place(path: &str, place: &DocumentPlace, stored: Option<&str>, now: f64) -> String {
    let mut memory = read_memory(stored);
    memory.insert(
        path.to_owned(),
        json!({ "page": place.page, "zoom": place.zoom.value(), "at": whole(now) }),
    );
    write_memory(memory)
}

fn whole(now: f64) -> Value {
    crate::items::to_value(&now)
}

// ---- the document each chat had open -----------------------------------------------------

/// Where the chats' documents are stored, as JSON.
pub const CHATS_KEY: &str = "klein.documents.chats";

/// What a tab's document is kept under. A draft has its own, even when other drafts share its project.
pub fn document_key(tab: &Tab) -> String {
    tab.chat_id
        .clone()
        .unwrap_or_else(|| format!("draft:{}", tab.id))
}

/// The document a chat last had open in the pane, as an absolute path.
pub fn chat_document(chat: &str, stored: Option<&str>) -> Option<String> {
    let memory = read_memory(stored);
    memory
        .get(chat)?
        .get("path")?
        .as_str()
        .filter(|path| !path.is_empty())
        .map(str::to_owned)
}

/// What to store to record (or, with `None`, forget) the document open in a chat, to reopen it after a restart.
pub fn set_chat_document(chat: &str, path: Option<&str>, stored: Option<&str>, now: f64) -> String {
    let mut chats = read_memory(stored);
    match path {
        Some(path) => {
            chats.insert(chat.to_owned(), json!({ "path": path, "at": whole(now) }));
        }
        None => {
            chats.shift_remove(chat);
        }
    }
    write_memory(chats)
}

// ---- zoom ---------------------------------------------------------------------------------

pub const ZOOM_MIN: f64 = 0.25;
pub const ZOOM_MAX: f64 = 5.0;
const ZOOM_STEPS: [f64; 17] = [
    0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0, 4.0, 5.0,
];

/// The next zoom step up (or, without `larger`, down) from `current`.
pub fn step_zoom(current: f64, larger: bool) -> f64 {
    if larger {
        return ZOOM_STEPS
            .into_iter()
            .find(|step| *step > current + 0.001)
            .unwrap_or(ZOOM_MAX);
    }
    ZOOM_STEPS
        .into_iter()
        .rev()
        .find(|step| *step < current - 0.001)
        .unwrap_or(ZOOM_MIN)
}

// ---- find in document ---------------------------------------------------------------------

/// A page's text as it is laid out: one string per run of text.
#[derive(Debug, Clone, PartialEq, Eq, Default, Deserialize)]
pub struct PageText {
    pub items: Vec<String>,
    /// Whether each item ends its line, so words either side of a break don't run together.
    pub eol: Vec<bool>,
}

/// A place in a page's text: a byte of one of its items.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TextPlace {
    pub item: usize,
    pub offset: usize,
}

/// One hit: the page (from 1), and where it starts and ends.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DocumentMatch {
    pub page: usize,
    pub start: TextPlace,
    pub end: TextPlace,
}

/// The most hits looked for.
pub const MATCH_LIMIT: usize = 2_000;

/// Every place `query` occurs, page by page, case and spacing ignored (a search for "gradient descent" finds it across a
/// line break). Ends are exclusive.
pub fn find_in_pages(pages: &[Option<PageText>], query: &str, limit: usize) -> Vec<DocumentMatch> {
    let needle = js::one_line(query).to_lowercase();
    let mut matches = Vec::new();
    if needle.is_empty() {
        return matches;
    }
    for (index, page) in pages.iter().enumerate() {
        let Some(page) = page else { continue };
        // The page as one string, spaces collapsed, with where each of its bytes came from and where that character ends.
        let mut flat = String::new();
        let mut origin: Vec<(TextPlace, TextPlace)> = Vec::new();
        let mut space = true;
        for (item, text) in page.items.iter().enumerate() {
            for (at, char) in text.char_indices() {
                let from = (
                    TextPlace { item, offset: at },
                    TextPlace {
                        item,
                        offset: at + char.len_utf8(),
                    },
                );
                let blank = js::is_space(char);
                if !(blank && space) {
                    if blank {
                        flat.push(' ');
                    } else {
                        flat.extend(char.to_lowercase());
                    }
                    origin.resize(flat.len(), from);
                }
                space = blank;
            }
            if page.eol.get(item) == Some(&true) && !space {
                flat.push(' ');
                let end = TextPlace {
                    item,
                    offset: text.len(),
                };
                origin.push((end, end));
                space = true;
            }
        }
        for (at, _) in flat.match_indices(&needle) {
            if matches.len() >= limit {
                return matches;
            }
            let (start, end) = (origin[at].0, origin[at + needle.len() - 1].1);
            matches.push(DocumentMatch {
                page: index + 1,
                start,
                end,
            });
        }
    }
    matches
}

// ---- asking about a passage or a region ---------------------------------------------------

/// How the composer names the file: relative to the chat's folder when it is inside it, otherwise the whole path, so the
/// agent can open it either way.
pub fn document_label<'a>(path: &'a str, folder: Option<&str>) -> &'a str {
    let folder = folder.filter(|folder| !folder.is_empty());
    let inside = folder.and_then(|folder| {
        let rest = path.strip_prefix(folder)?;
        if folder.ends_with('/') {
            Some(rest)
        } else {
            rest.strip_prefix('/')
        }
    });
    inside.unwrap_or(path)
}

/// Where a quote came from, as its last line: the agent reads it under the quote.
pub fn source_line(label: &str, page: u64) -> String {
    format!("\u{2014} {label}, page {page}")
}

/// A selection in the pane as the quote it becomes: the text, tidied, then its source.
pub fn passage_quote(selected: &str, label: &str, page: u64) -> String {
    let text = selected.replace('\u{ad}', "");
    let text = re!(r"[ \t]+\n").replace_all(&text, "\n");
    let text = re!(r"\n{3,}").replace_all(&text, "\n\n");
    format!("{}\n{}", js::trim(&text), source_line(label, page))
}

/// The quote that rides with a region's image, so the agent knows what it is looking at.
pub fn region_quote(label: &str, page: u64) -> String {
    format!("[The attached image: a region of {label}, page {page}]")
}

/// A region's image file name: `slides-p14.png`.
pub fn region_file_name(name: &str, page: u64) -> String {
    let stem = re!(r"(?i)\.pdf$").replace(name, "");
    let mut plain = String::new();
    for char in stem.chars() {
        if is_letter_or_number(char) || matches!(char, '.' | '_' | '-') {
            plain.push(char);
        } else if !plain.ends_with('\0') {
            // One dash for a run of them, apart from the dashes that were there.
            plain.push('\0');
        }
    }
    let plain = plain.replace('\0', "-");
    let plain = plain.trim_matches('-');
    format!(
        "{}-p{page}.png",
        if plain.is_empty() { "document" } else { plain }
    )
}

/// A dragged box, in page units (fractions of the page's width and height).
#[derive(Debug, Clone, Copy, PartialEq, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Region {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

/// The box between two points on a page, both as fractions, clamped to the page.
pub fn region_between(a: (f64, f64), b: (f64, f64)) -> Region {
    let clamp = |value: f64| value.clamp(0.0, 1.0);
    let (x1, x2) = (clamp(a.0.min(b.0)), clamp(a.0.max(b.0)));
    let (y1, y2) = (clamp(a.1.min(b.1)), clamp(a.1.max(b.1)));
    Region {
        x: x1,
        y: y1,
        width: x2 - x1,
        height: y2 - y1,
    }
}

/// What goes to the composer, added to anything already on its way there.
pub fn with_prefill(
    current: Option<&Prefill>,
    references: Vec<Reference>,
    attachments: Vec<klein_wire::Attachment>,
    now: f64,
) -> Prefill {
    let current = current.cloned().unwrap_or_default();
    Prefill {
        text: current.text,
        references: Some(
            current
                .references
                .into_iter()
                .flatten()
                .chain(references)
                .collect(),
        ),
        attachments: Some(
            current
                .attachments
                .into_iter()
                .flatten()
                .chain(attachments)
                .collect(),
        ),
        quiet: None,
        nonce: now,
    }
}
