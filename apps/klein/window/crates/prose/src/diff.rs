//! Patches as elements: the rows of one, and a file with a head that opens its diff.

use crate::{
    Ink,
    patch::{DiffKind, DiffLine, parse_patch, patch_note, runs},
    view::BAR,
};
use hayai::*;
use klein_kit::Tip;
use klein_look::{
    Type, fade, icons,
    motion::{self, eased},
    size, tokens, words,
};
use std::{ops::Range, rc::Rc};

/// How many files a list of changed ones shows.
pub const MAX_ROWS: usize = 400;
/// Lines drawn before "show more".
const LINE_BUDGET: usize = 1200;
const LINE: f32 = 20.0;
/// The columns of numbers and of signs, 3.4 and 1.4 times the size; without numbers, 28 pixels for the signs.
const NUMBER: f32 = 42.5;
const SIGN: f32 = 17.5;
const SIGN_ALONE: f32 = 28.0;

/// How a diff is shown.
#[derive(Clone, Copy, Debug)]
pub struct DiffLook {
    /// Off for hunks made from the text before and after an edit: no made-up line numbers, and no headers.
    pub numbered: bool,
    /// Room above and below, 8 under a step of the agent's work.
    pub pad: f32,
    /// What it stands on. The numbers hide long lines that are scrolled under them.
    pub surface: fn(&klein_look::Tokens) -> Color,
}
impl Default for DiffLook {
    fn default() -> DiffLook {
        DiffLook { numbered: true, pad: 0.0, surface: |tokens| tokens.card }
    }
}

fn sans(size: f32, line: f32) -> Type {
    Type::new(size, line).body()
}
fn note(text: impl Fn() -> String + 'static) -> El {
    words(text, sans(size::TEXT_META, LINE)).color(move || tokens().muted).pad(12.0, 8.0)
}

fn tint(kind: DiffKind) -> Color {
    match kind {
        DiffKind::Add => fade(tokens().green, 0.1),
        DiffKind::Del => fade(tokens().rose, 0.1),
        _ => Color::CLEAR,
    }
}
/// The tints of some rows, over the whole width.
fn tints(lines: Rc<Vec<DiffLine>>, run: Range<usize>, under: Option<fn(&klein_look::Tokens) -> Color>) -> El {
    canvas(move |painter| {
        let width = painter.w();
        if let Some(under) = under {
            painter.rect(0.0, 0.0, width, painter.h(), 0.0, under(&tokens()));
        }
        let mut from = run.start;
        while from < run.end {
            let kind = lines[from].kind;
            let count = lines[from..run.end].iter().take_while(|line| line.kind == kind).count();
            if tint(kind) != Color::CLEAR {
                painter.rect(0.0, (from - run.start) as f32 * LINE, width, count as f32 * LINE, 0.0, tint(kind));
            }
            from += count;
        }
    }).fill().click_through()
}

fn code(ty: Type) -> TextStyle {
    TextStyle { wrap: false, ellipsis: Ellipsis::None, tab: 4.0, ..ty.style(tokens().foreground) }
}

fn rows(lines: &Rc<Vec<DiffLine>>, run: Range<usize>) -> El {
    let (own, whole) = (lines.clone(), run.clone());
    let text = rich(move || {
        let muted = tokens().muted;
        own[run.clone()].iter().enumerate().fold(Rich::new(), |rich, (at, line)| {
            let rich = if at > 0 { rich.text("\n") } else { rich };
            let text = if line.text.is_empty() { " " } else { &line.text };
            let meta = line.kind == DiffKind::Meta;
            rich.span(text, if meta { SpanStyle { color: Some(muted), italic: Some(true), ..Default::default() } } else { SpanStyle::default() })
        })
    });
    let (own, run) = (lines.clone(), whole);
    let words = move || own[run.clone()].iter().map(|line| if line.text.is_empty() { " " } else { &line.text }).collect::<Vec<_>>().join("\n");
    crate::found::findable(text.text_as(|| code(Type::CODE)), move || crate::found::Set { text: words(), base: code(Type::CODE), spans: vec![] })
}

/// Numbers and signs of some rows.
fn gutter(lines: &Rc<Vec<DiffLine>>, run: Range<usize>, look: DiffLook) -> El {
    let column = |width: f32, pad: f32, align: f32, ty: Type, of: fn(&DiffLine) -> (String, Ink)| {
        let (lines, run) = (lines.clone(), run.clone());
        let text = rich(move || {
            let tokens = tokens();
            lines[run.clone()].iter().enumerate().fold(Rich::new(), |rich, (at, line)| {
                let (text, ink) = of(line);
                let rich = if at > 0 { rich.text("\n") } else { rich };
                rich.span(&text, SpanStyle { color: Some(ink.of(&tokens)), ..Default::default() })
            })
        });
        text.text_as(move || TextStyle { align, ..code(ty) }).w(width).pad_each(0.0, 0.0, pad, 0.0).shrink(0.0)
    };
    let number = Type { size: size::TEXT_MICRO, tracking: klein_look::BODY_TRACKING / size::TEXT_MICRO, ..Type::CODE };
    let sign: fn(&DiffLine) -> (String, Ink) = |line| match line.kind {
        DiffKind::Add => ("+".to_owned(), Ink::Green),
        DiffKind::Del => ("−".to_owned(), Ink::Rose),
        _ => (String::new(), Ink::Muted),
    };
    let mut columns = Vec::new();
    if look.numbered {
        columns.push(column(NUMBER, 8.0, 1.0, number, |line| (line.old.map_or_else(String::new, |number| number.to_string()), Ink::Muted)));
        columns.push(column(NUMBER, 8.0, 1.0, number, |line| (line.new.map_or_else(String::new, |number| number.to_string()), Ink::Muted)));
    }
    columns.push(column(if look.numbered { SIGN } else { SIGN_ALONE }, 0.0, 0.5, Type::CODE, sign));
    let count = run.len() as f32;
    col().h(count * LINE).children([tints(lines.clone(), run.clone(), Some(look.surface)), row().children(columns)])
}

/// The rows of a patch, in lines of 20. It scrolls sideways by itself when a line is longer than there is room; the numbers
/// and signs stay. Up and down is for what is around it.
pub fn diff_view(patch: impl Fn() -> Rc<str> + 'static, look: DiffLook) -> El {
    diff_of(patch, look, None)
}

/// The same in a `view` that scrolls both ways, with its bars at its own edges. The numbers and signs stay in this one too.
pub fn diff_in(view: El, patch: impl Fn() -> Rc<str> + 'static, look: DiffLook) -> El {
    diff_of(patch, look, Some(view))
}

fn diff_of(patch: impl Fn() -> Rc<str> + 'static, look: DiffLook, view: Option<El>) -> El {
    let read = memo(move || {
        let patch = patch();
        (Rc::new(parse_patch(&patch)), patch_note(&patch))
    });
    col().dynamic(move || {
        let (lines, said) = read.get();
        // A hunk header with no lines under it, as of an empty file, shows nothing either.
        if lines.iter().all(|line| line.kind == DiffKind::Hunk) {
            let said = said.unwrap_or_else(|| "No textual changes.".to_owned());
            return vec![note(move || said.clone())];
        }
        vec![diff_rows(lines, said, look, view)]
    })
}

fn diff_rows(lines: Rc<Vec<DiffLine>>, said: Option<String>, look: DiffLook, view: Option<El>) -> El {
    let limit = signal(LINE_BUDGET);
    let shown = {
        let lines = lines.clone();
        move || runs(&lines[..limit.get().min(lines.len())])
    };
    let edge = if look.numbered { 2.0 * NUMBER + SIGN } else { SIGN_ALONE };
    let gap = |show: bool| col().child_if(move || show, || row().h(9.0).pad_each(0.0, 4.0, 0.0, 4.0).child(row().grow().h(1.0).bg(move || tokens().hairline)));
    let text = {
        let lines = lines.clone();
        move |run: Signal<Range<usize>>| {
            let run = run.peek();
            let first = &lines[run.start];
            match first.kind {
                DiffKind::Hunk if look.numbered => {
                    let text = first.text.clone();
                    let header = hayai::text(text).text_as(|| TextStyle { color: tokens().muted, ..code(Type::CODE) });
                    header.pad(12.0, 6.0)
                }
                DiffKind::Hunk => gap(run.start > 0),
                _ => col().children([tints(lines.clone(), run.clone(), None), col().pad_each(edge, 0.0, 12.0, 0.0).child(rows(&lines, run))]),
            }
        }
    };
    let signs = {
        let lines = lines.clone();
        move |run: Signal<Range<usize>>| {
            let run = run.peek();
            match lines[run.start].kind {
                DiffKind::Hunk => row().h(if look.numbered { 32.0 } else if run.start > 0 { 9.0 } else { 0.0 }),
                _ => gutter(&lines, run, look),
            }
        }
    };
    // Each place keeps its element while more lines are added at the end.
    let key = |run: &Range<usize>| (run.start, run.end);
    let body = col().each(shown.clone(), key, text);
    let side = col().w(edge).each(shown, key, signs).pin(Some(0.0), Some(0.0), None, None).unselectable().click_through();
    let (scroller, over) = if let Some(view) = view {
        let at = view.scrolled();
        effect(move || _ = side.pin(Some(at.get().0), Some(0.0), None, None));
        (body.min_w(Len::Part(1.0)), signal(false))
    } else {
        let scroller = col().scroll_x();
        let (room, full) = (scroller.measured(), scroller.content_size());
        effect(move || _ = body.min_w(room.get().0));
        (scroller.child(body), memo(move || full.get().0 > room.get().0 + 0.5))
    };
    let count = lines.len();
    let more = move || {
        let left = LINE_BUDGET.min(count - limit.get().min(count));
        format!("Show {left} more {}", if left == 1 { "line" } else { "lines" })
    };
    let pad = look.pad;
    col().pad(0.0, pad)
        .children(said.map(|said| note(move || said.clone())))
        .child(col().children([scroller, side]))
        .child_if(move || limit.get() < count, move || {
            let over = signal(false);
            row().child(words(more, sans(size::TEXT_META, LINE)).color(move || if over.get() { tokens().foreground } else { tokens().muted }).pad(12.0, 8.0)
                .on_hover(move |on| over.set(on)).on_click(move || limit.update(|limit| *limit += LINE_BUDGET)).role(Role::Button)).unselectable()
        })
        .child_if(move || over.get(), || row().h(BAR))
}

/// How many lines came and went: "+3 −1".
pub fn diff_stat(additions: impl Fn() -> u32 + 'static, deletions: impl Fn() -> u32 + 'static) -> El {
    let ty = sans(size::TEXT_META, LINE).tabular();
    let (additions, deletions) = (memo(additions), memo(deletions));
    row().gap(6.0).shrink(0.0)
        .child_if(move || additions.get() > 0, move || words(move || format!("+{}", additions.get()), ty).color(move || tokens().green).one_line())
        .child_if(move || deletions.get() > 0, move || words(move || format!("−{}", deletions.get()), ty).color(move || tokens().rose).one_line())
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, Debug, Default)]
pub enum FileStatus {
    Added,
    #[default]
    Modified,
    Deleted,
    Renamed,
}

/// A file that changed, as `FileDiff` of the wire has it.
#[derive(Clone, PartialEq, Debug, Default)]
pub struct ChangedFile {
    pub path: String,
    pub old_path: Option<String>,
    pub status: FileStatus,
    pub additions: u32,
    pub deletions: u32,
    pub patch: Rc<str>,
    pub binary: bool,
    /// The patch was cut short.
    pub truncated: bool,
}

/// How a row of `file_diff` is used.
#[derive(Clone)]
pub struct FileRow {
    pub numbered: bool,
    /// Whether the diff is open. The row sets it; set it to open the file from elsewhere.
    pub open: Signal<bool>,
    /// In a reply's list of changes: a lower row, and the diff a surface of its own. Otherwise as in the review.
    pub inline: bool,
    /// Opens the file in the editor.
    pub open_file: Option<Rc<dyn Fn(&str)>>,
    /// More buttons, left of the one that opens the file.
    pub actions: Option<Rc<dyn Fn() -> Vec<El>>>,
}

/// One file: a head that opens its diff.
pub fn file_diff(file: Signal<ChangedFile>, row_look: FileRow) -> El {
    let FileRow { numbered, open, inline, open_file, actions } = row_look;
    let first = file.peek();
    // A saved diff past its size may keep no patch at all, only the note that it was cut.
    let can_open = memo(move || file.with(|file| !file.patch.is_empty() || file.binary || file.truncated));
    let over = signal(false);
    let sign = memo(move || file.with(|file| match file.status {
        FileStatus::Added => (icons::FILE_PLUS, Ink::Green),
        FileStatus::Deleted => (icons::FILE_MINUS, Ink::Rose),
        FileStatus::Renamed => (icons::FILE_SYMLINK, Ink::Muted),
        FileStatus::Modified => (icons::FILE_DIFF, Ink::Muted),
    }));
    let name = rich(move || file.with(|file| {
        let (folder, name) = file.path.split_at(file.path.rfind('/').map_or(0, |at| at + 1));
        let gone = file.status == FileStatus::Deleted;
        // A spacing of its own keeps the name from being kerned with the folder, which are two spans in Klein.
        Rich::new().colored(folder, tokens().muted).span(name, SpanStyle { strike: gone, tracking: Some(Type::UI.tracking), ..Default::default() })
    }));
    // The name stays when a long folder has to be cut.
    let name = name.text_as(|| TextStyle { wrap: false, ellipsis: Ellipsis::Start, ..Type::UI.style(tokens().foreground) });
    let turned = eased(move || if open.get() { 90.0 } else { 0.0 }, motion::BASE, motion::EASE);
    let (additions, deletions) = (move || file.with(|file| file.additions), move || file.with(|file| file.deletions));
    let title = file.with(|file| match &file.old_path {
        Some(old) => format!("{old} → {}", file.path),
        None => file.path.clone(),
    });
    let (height, pad) = if inline { (30.0, (8.0, 8.0)) } else { (36.0, (14.0, 8.0)) };
    let toggle = row().grow().min_w(0.0).h(height).gap(10.0).align(Align::Center).pad_each(pad.0, 0.0, pad.1, 0.0)
        .children([
            row().size(14.0, 14.0).shrink(0.0).dynamic(move || vec![klein_look::icon(sign.get().0, 14.0).color(move || sign.get().1.of(&tokens()))]),
            row().grow().min_w(0.0).child(name),
            diff_stat(additions, deletions),
        ])
        .child_if(move || can_open.get(), move || klein_look::icon(icons::CHEVRON_RIGHT, 12.0).color(move || tokens().muted).rotate(move || turned.get()).shrink(0.0))
        .on_click(move || if can_open.peek() { open.update(|open| *open = !*open) })
        .role(Role::Button).label(title.clone()).title(title).expanded(move || open.get()).unselectable();
    let mut head = row().align(Align::Center).gap(2.0).pad_each(0.0, 0.0, 8.0, 0.0).child(toggle);
    if inline {
        head = head.radius(size::RADIUS_MD).bg(move || if over.get() && can_open.get() { tokens().hover } else { Color::CLEAR }).on_hover(move |on| over.set(on));
    }
    if let Some(actions) = &actions {
        head = head.children(actions());
    }
    if let Some(open_file) = open_file {
        head = head.child_if(move || file.with(|file| file.status != FileStatus::Deleted), move || {
            let (over, open_file) = (signal(false), open_file.clone());
            let ink = move || if over.get() { tokens().foreground } else { tokens().muted };
            row().size(24.0, 24.0).center().shrink(0.0).radius(size::RADIUS_SM).bg(move || if over.get() { tokens().hover } else { Color::CLEAR })
                .child(klein_look::icon(icons::EXTERNAL_LINK, 12.0).color(ink)).on_hover(move |on| over.set(on))
                .on_click(move || open_file(&file.peek().path)).role(Role::Button).label(format!("Open {}", first.path)).title("Open in editor")
        });
    }
    let body = move || {
        let parts = col().dynamic(move || {
            let (binary, truncated, empty) = file.with(|file| (file.binary, file.truncated, file.patch.is_empty()));
            let mut parts = Vec::new();
            if binary {
                parts.push(note(|| "Binary file changed.".to_owned()));
            } else if !empty || !truncated {
                let surface: fn(&klein_look::Tokens) -> Color = if inline { |tokens| tokens.card } else { |tokens| tokens.background };
                parts.push(diff_view(move || file.with(|file| file.patch.clone()), DiffLook { numbered, pad: 0.0, surface }));
            }
            if truncated {
                parts.push(note(|| "This diff was cut short; open the file to see all of it.".to_owned()));
            }
            parts
        });
        let boxed = col().max_h(520.0).scroll().child(parts).selectable();
        if inline {
            col().pad_each(8.0, 2.0, 8.0, 10.0).child(boxed.bg(move || tokens().card).radius(size::CARD_RADIUS).clip())
        } else {
            col().children([row().h(1.0).bg(move || tokens().hairline), boxed])
        }
    };
    col().child(head).child_if(move || open.get(), body)
}
