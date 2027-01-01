//! `composer-attachments.ts`: what may be attached to a message, and what a paste or a drop brings.

use klein_wire::{Attachment, Mention, MentionFile};

use crate::js::{self, re};
use crate::shared::file_uris::file_uri_paths;
use crate::shared::ipc::{
    MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TURN, MAX_ATTACHMENTS_TOTAL_BYTES,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NoticeTone {
    Error,
    Warning,
    Note,
}

/// A line above the prompt: something failed, needs fixing, or is just so you know.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComposerNotice {
    pub message: String,
    pub tone: NoticeTone,
}

impl ComposerNotice {
    fn note(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            tone: NoticeTone::Note,
        }
    }

    pub fn error(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            tone: NoticeTone::Error,
        }
    }
}

pub fn already_attached(count: usize) -> ComposerNotice {
    ComposerNotice::note(if count == 1 {
        "That file is already attached."
    } else {
        "Those files are already attached."
    })
}

/// A file to attach, before its bytes are read.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct PickedFile {
    pub name: String,
    pub mime_type: String,
    pub size: f64,
}

/// Which of the files to stage, one after the other so memory stays within one file's size; or why none of them. Those
/// that look attached already are left out.
pub fn files_to_stage(
    files: &[PickedFile],
    existing: &[Attachment],
    max_bytes: Option<f64>,
) -> Result<Vec<usize>, ComposerNotice> {
    // Caught before staging, so a full draft says so rather than that it's full.
    let fresh: Vec<usize> = (0..files.len())
        .filter(|at| !looks_attached(&files[*at], existing))
        .collect();
    if !files.is_empty() && fresh.is_empty() {
        return Err(already_attached(files.len()));
    }
    let picked: Vec<&PickedFile> = fresh.iter().map(|at| &files[*at]).collect();
    match validate_files(&picked, existing, max_bytes.unwrap_or(MAX_ATTACHMENT_BYTES)) {
        Some(problem) => Err(ComposerNotice::error(problem)),
        None => Ok(fresh),
    }
}

/// What a file is staged as: its own name, or one for a picture from the clipboard, which has none. `index` is its place
/// among the files staged together.
pub fn staged_name(file: &PickedFile, index: usize) -> String {
    if !file.name.is_empty() {
        return file.name.clone();
    }
    let extension = match file.mime_type.as_str() {
        "image/jpeg" => "jpg",
        "image/gif" => "gif",
        "image/webp" => "webp",
        _ => "png",
    };
    // The name shows on the chip, the message and, for an image-only prompt, the chat's title.
    let number = if index > 0 {
        format!(" {}", index + 1)
    } else {
        String::new()
    };
    format!("Pasted image{number}.{extension}")
}

/// What to say about a file that couldn't be read.
pub fn unreadable(name: &str) -> ComposerNotice {
    ComposerNotice::error(format!(
        "Couldn't read {}.",
        if name.is_empty() { "that file" } else { name }
    ))
}

fn total(attachments: &[Attachment]) -> f64 {
    attachments.iter().map(|attachment| attachment.size).sum()
}

fn too_many(count: usize) -> Option<String> {
    (count > MAX_ATTACHMENTS_PER_TURN)
        .then(|| format!("Attach at most {MAX_ATTACHMENTS_PER_TURN} files per turn."))
}

fn too_much(size: f64) -> Option<String> {
    (size > MAX_ATTACHMENTS_TOTAL_BYTES).then(|| {
        format!(
            "Attachments can total at most {}.",
            format_bytes(MAX_ATTACHMENTS_TOTAL_BYTES)
        )
    })
}

pub fn validate_draft_attachments(
    existing: &[Attachment],
    incoming: &[Attachment],
) -> Option<String> {
    too_many(existing.len() + incoming.len())
        .or_else(|| too_much(total(existing) + total(incoming)))
}

fn validate_files(
    files: &[&PickedFile],
    existing: &[Attachment],
    max_bytes: f64,
) -> Option<String> {
    if files.is_empty() {
        return Some("No files were provided.".to_owned());
    }
    if let Some(problem) = too_many(existing.len() + files.len()) {
        return Some(problem);
    }
    let limit = MAX_ATTACHMENT_BYTES.min(max_bytes);
    for file in files {
        let name = if file.name.is_empty() {
            "That file"
        } else {
            &file.name
        };
        if file.size <= 0.0 {
            return Some(format!("{name} is empty."));
        }
        if file.size > limit {
            return Some(format!("{name} is larger than {}.", format_bytes(limit)));
        }
    }
    too_much(total(existing) + files.iter().map(|file| file.size).sum::<f64>())
}

/// A dropped folder in the text of a message: the mention `@` makes of one in the chat's folder (`inside`), or the full
/// path of one elsewhere. That is always quoted, as a message that starts with a bare "/" reads as a command.
pub fn folder_text(path: &str, inside: bool) -> (String, Option<Mention>) {
    if !inside {
        return (format!("\"{path}\""), None);
    }
    let label = if path.contains(js::is_space) {
        format!("\"{path}\"")
    } else {
        path.to_owned()
    };
    let mention = MentionFile {
        label: label.clone(),
        path: path.to_owned(),
        directory: Some(true),
    };
    (format!("@{label}"), Some(mention.into()))
}

/// Why folders dropped on a chat that runs on another machine aren't in its message.
pub fn folders_elsewhere(names: &[String]) -> ComposerNotice {
    ComposerNotice::note(match names {
        [name] => {
            format!("{name} is a folder on this computer, and this chat runs on another machine. Drop its files instead.")
        }
        _ => {
            "Those folders are on this computer, and this chat runs on another machine. Drop their files instead.".into()
        }
    })
}

/// What a paste into the composer should do.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PasteIntent {
    Text,
    /// Attach the files the clipboard holds, by their place among `files`, or among `pictures` when there are none.
    Files(Vec<usize>),
    /// A file manager's copy, which only names its files: import them from disk.
    Paths(Vec<String>),
}

/// `files` and `pictures` are the kinds (MIME types) of what the clipboard holds as files, and as anything else that has
/// bytes; `uri_list` and `text` are its texts.
pub fn paste_intent(files: &[&str], pictures: &[&str], uri_list: &str, text: &str) -> PasteIntent {
    let all = || PasteIntent::Files((0..files.len()).collect());
    let is_picture = |kind: &str| kind.starts_with("image/");
    // Only a file manager puts anything but pictures here.
    if files.iter().any(|kind| !is_picture(kind)) {
        return all();
    }
    let paths = file_uri_paths(uri_list);
    if !paths.is_empty() {
        return if files.is_empty() {
            PasteIntent::Paths(paths)
        } else {
            all()
        };
    }
    let images = if files.is_empty() {
        PasteIntent::Files(
            (0..pictures.len())
                .filter(|at| is_picture(pictures[*at]))
                .collect(),
        )
    } else {
        all()
    };
    if images == PasteIntent::Files(Vec::new()) {
        return PasteIntent::Text;
    }
    // Spreadsheets, office apps and web pages put a picture of the selection next to its text, and the text is what was
    // meant. A browser's "Copy image" adds at most the image's address.
    let text = js::trim(text);
    if !text.is_empty() && !re!(r"^https?://\S+$").is_match(text) {
        PasteIntent::Text
    } else {
        images
    }
}

/// The same file staged twice: same bytes, or, for drafts staged before digests, the same copy.
pub fn same_attachment(a: &Attachment, b: &Attachment) -> bool {
    match (&a.digest, &b.digest) {
        (Some(a), Some(b)) => a == b,
        _ => a.path == b.path,
    }
}

/// Splits newly staged files into those to keep and copies of what is already attached.
pub fn partition_duplicates(
    existing: &[Attachment],
    incoming: &[Attachment],
) -> (Vec<Attachment>, Vec<Attachment>) {
    let (mut fresh, mut duplicates): (Vec<Attachment>, Vec<Attachment>) = (Vec::new(), Vec::new());
    for attachment in incoming {
        let seen = existing
            .iter()
            .chain(&fresh)
            .any(|other| same_attachment(other, attachment));
        if seen { &mut duplicates } else { &mut fresh }.push(attachment.clone());
    }
    (fresh, duplicates)
}

/// Newly staged files: those to add, those to throw away, and what to say about it.
#[derive(Debug, Clone, PartialEq, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Adoption {
    pub keep: Vec<Attachment>,
    pub discard: Vec<Attachment>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub notice: Option<ComposerNotice>,
}

pub fn plan_adoption(existing: &[Attachment], incoming: &[Attachment]) -> Adoption {
    // A cancelled dialog brings nothing, and nothing needs saying.
    if incoming.is_empty() {
        return Adoption::default();
    }
    let (fresh, duplicates) = partition_duplicates(existing, incoming);
    if fresh.is_empty() {
        return Adoption {
            discard: duplicates,
            notice: Some(already_attached(incoming.len())),
            ..Adoption::default()
        };
    }
    if let Some(problem) = validate_draft_attachments(existing, &fresh) {
        let notice = Some(ComposerNotice::error(problem));
        return Adoption {
            discard: incoming.to_vec(),
            notice,
            ..Adoption::default()
        };
    }
    Adoption {
        keep: fresh,
        discard: duplicates,
        notice: None,
    }
}

/// A cheap guess before staging: same name and size as something attached.
pub fn looks_attached(file: &PickedFile, existing: &[Attachment]) -> bool {
    existing
        .iter()
        .any(|attachment| attachment.name == file.name && attachment.size == file.size)
}

/// The service's errors arrive as "Error invoking remote method 'x': Error: <message>" from Electron's calls.
pub fn error_text(message: &str) -> String {
    re!(r"^Error invoking remote method '[^']+': (\w*Error: )?")
        .replace(message, "")
        .into_owned()
}

const MB: f64 = 1_024.0 * 1_024.0;

fn format_bytes(bytes: f64) -> String {
    if bytes < MB {
        return kilobytes(bytes);
    }
    format!("{} MB", js::number(js::round(bytes / MB * 10.0) / 10.0))
}

fn kilobytes(bytes: f64) -> String {
    format!("{} KB", js::number(js::round(bytes / 1_024.0).max(1.0)))
}

/// A file's size as its chip has it.
pub fn format_attachment_bytes(bytes: f64) -> String {
    if bytes < MB {
        return kilobytes(bytes);
    }
    format!(
        "{} MB",
        js::fixed(bytes / MB, usize::from(bytes < 10.0 * MB))
    )
}
