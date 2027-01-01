//! PDFs and HTML files beside the chat (document-pane.tsx): a list of the folder's documents until one is open.

mod find;
mod text;
mod thumbs;
mod view;

use std::cell::Cell;
use std::rc::Rc;

use hayai::*;
use klein_app::{App, DocumentOpen, PdfPageSize, SurfaceKind};
use klein_kit::{Bar, Button, IconButton, Kind, Size, TextField, Tip, item_button, scroller, spinner};
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_model::document_links::Zoom;
use klein_web::{Page, follow_theme, viz_theme};
use klein_wire::{DirTarget, FileLinkAction, HtmlDocumentFile, ReadDocumentAnswer};
use serde_json::{Value, json};

use crate::within::Within;

pub(crate) const PANEL_X: f32 = 20.0;

/// A PDF the service has open. It lets go of it with the last one who holds this.
struct Document {
    app: App,
    id: String,
    path: String,
    name: String,
    modified: f64,
    sizes: Vec<PdfPageSize>,
}

impl PartialEq for Document {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
    }
}

impl Drop for Document {
    fn drop(&mut self) {
        self.app.pdf_close(&self.id);
    }
}

/// A number no other open page or document has.
fn next_number() -> u64 {
    thread_local!(static LAST: Cell<u64> = const { Cell::new(0) });
    LAST.set(LAST.get() + 1);
    LAST.get()
}

/// The name of the file a path ends in.
fn file_name(path: &str) -> String {
    path.rsplit(['/', '\\']).next().unwrap_or(path).to_owned()
}

#[derive(Clone, Copy, PartialEq, Debug)]
struct Jump {
    page: u64,
    nonce: u64,
}

/// What the pane shows.
#[derive(Clone, PartialEq, Debug)]
enum Front {
    List,
    Opening(String),
    Html(HtmlDocumentFile, u64),
    Pdf(String),
}

/// Everything about the document that was asked for.
#[derive(Clone, Copy)]
struct Open {
    doc: Signal<Option<Rc<Document>>>,
    html: Signal<Option<(HtmlDocumentFile, u64)>>,
    loading: Signal<bool>,
    error: Signal<Option<String>>,
    /// A page to scroll to once the pages are laid out.
    jump: Signal<Option<Jump>>,
    zoom: Signal<Zoom>,
}

/// The document pane.
pub fn documents(app: App) -> El {
    let asked = memo(move || app.document());
    let open = Open { doc: signal(None), html: signal(None), loading: signal(false), error: signal(None), jump: signal(None), zoom: signal(Zoom::Fit) };
    let turn = Rc::new(Cell::new(0u64));
    let nonce = memo(move || asked.get().map(|request| request.nonce));
    let now = turn.clone();
    effect(move || {
        nonce.get();
        now.set(now.get() + 1);
        if let Some(request) = asked.peek() {
            untrack(|| read(app, open, request, now.clone()));
        }
    });
    on_cleanup(move || turn.set(turn.get() + 1));

    let front = memo(move || {
        let Some(request) = asked.get() else { return Front::List };
        if let Some((file, nonce)) = open.html.get()
            && nonce == request.nonce
        {
            return Front::Html(file, nonce);
        }
        match open.doc.get() {
            Some(doc) => Front::Pdf(doc.path.clone()),
            None if open.loading.get() || open.error.get().is_none() => Front::Opening(file_name(&request.path)),
            None => Front::List,
        }
    });
    let pane = col().fill();
    let within = Within::new(app.document_focused);
    pane.dynamic(move || {
        let front = front.get();
        let within = within.clone();
        untrack(move || {
            vec![match front {
                Front::List => list(app, open.error),
                Front::Opening(name) => status(16.0, format!("Opening {name}\u{2026}"), PANEL_X),
                Front::Html(file, _) => html(app, file),
                Front::Pdf(_) => view::view(app, open, within),
            }]
        })
    })
}

fn read(app: App, open: Open, request: DocumentOpen, turn: Rc<Cell<u64>>) {
    let at = turn.get();
    open.error.set(None);
    open.html.set(None);
    if open.doc.with(|doc| doc.as_ref().is_none_or(|doc| doc.path != request.path)) {
        open.loading.set(true);
    }
    let fail = move |why: String| {
        open.error.set(Some(why));
        open.loading.set(false);
    };
    app.read_document(request.target.as_ref(), &request.path).then(move |answer| {
        if turn.get() != at {
            return;
        }
        let file = match answer {
            Ok(ReadDocumentAnswer::DocumentFile(file)) => file,
            Ok(ReadDocumentAnswer::HtmlDocumentFile(file)) => {
                open.html.set(Some((file.clone(), request.nonce)));
                open.doc.set(None);
                open.loading.set(false);
                app.document_resolved(&file.path);
                return;
            }
            Ok(ReadDocumentAnswer::Unknown(_)) => return fail("This file can't be shown here.".to_owned()),
            Err(why) => return fail(why),
        };
        app.document_resolved(&file.path);
        let before = open.doc.peek();
        if before.as_ref().is_some_and(|doc| doc.path == file.path && doc.modified == file.modified) {
            if let Some(page) = request.page {
                open.jump.set(Some(Jump { page, nonce: request.nonce }));
            }
            open.loading.set(false);
            return;
        }
        let id = format!("pdf{}", next_number());
        let name = id.clone();
        app.pdf_open(&id, file.bytes.clone()).then(move |sizes| {
            let sizes = match sizes {
                Ok(sizes) => sizes,
                Err(why) if turn.get() == at => return fail(why),
                Err(_) => return,
            };
            let doc = Document { app, id: name, path: file.path, name: file.name, modified: file.modified, sizes };
            // Somebody asked for another one meanwhile: dropping it closes it.
            if turn.get() != at || doc.sizes.is_empty() {
                return;
            }
            let place = app.document_place(&doc.path);
            // The same file again (changed on disk) keeps the page it was on.
            let same = before.is_some_and(|before| before.path == doc.path);
            let kept = place.as_ref().map(|place| place.page).filter(|_| !same);
            let page = request.page.or(kept).unwrap_or(1).min(doc.sizes.len() as u64);
            if !same {
                open.zoom.set(place.map_or(Zoom::Fit, |place| place.zoom));
            }
            open.jump.set(Some(Jump { page, nonce: request.nonce }));
            open.doc.set(Some(Rc::new(doc)));
            open.loading.set(false);
        });
    });
}

/// Something is on its way.
fn status(wheel: f32, says: String, left: f32) -> El {
    let line = words(says, Type::UI).color(|| tokens().muted).ellipsis_line();
    row().align(Align::Center).gap(8.0).pad(left, 12.0).children([spinner(wheel).color(|| tokens().muted), line])
}

/// One line that ends in dots when there is no room.
pub(crate) trait OneLine {
    fn ellipsis_line(self) -> El;
}
impl OneLine for El {
    fn ellipsis_line(self) -> El {
        self.one_line().ellipsis(Ellipsis::End).shrink(1.0).min_w(0.0)
    }
}

/// An icon of 14 that is a button of the toolbar.
fn tool<M>(name: impl Prop<String, M>, glyph: icons::Icon) -> IconButton {
    sized_tool(name, glyph, 14.0)
}
fn sized_tool<M>(name: impl Prop<String, M>, glyph: icons::Icon, size: f32) -> IconButton {
    IconButton::painted(name, move |ink| icon(glyph, size).color(ink)).size(Size::Sm)
}

fn toolbar() -> El {
    let line = col().h(1.0).pin(Some(0.0), None, Some(0.0), Some(0.0)).bg(|| tokens().hairline);
    row().align(Align::Center).gap(2.0).h(44.0).shrink(0.0).pad_each(12.0, 4.0, 14.0, 8.0).role(Role::Toolbar).label("Document").child(line)
}

/// What is open, as a button.
fn name_button(name: &str, tip: String, before: Option<icons::Icon>, after: Option<icons::Icon>, act: impl Fn() + 'static) -> El {
    let name = name.to_owned();
    let small = |glyph, size| icon(glyph, size).color(|| tokens().muted).shrink(0.0);
    let button = item_button(Kind::Trigger, false, act, move |_| {
        let label = words(name, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground).ellipsis_line();
        before.map(|glyph| small(glyph, 14.0)).into_iter().chain([label]).chain(after.map(|glyph| small(glyph, 12.0))).collect()
    });
    button.radius(size::RADIUS_SM).gap(4.0).h(28.0).pad(8.0, 0.0).shrink(1.0).min_w(0.0).title(tip)
}

/// An error under the toolbar.
fn error_line(why: impl Fn() -> String + 'static, dismiss: Option<El>) -> El {
    let line = words(why, Type::new(size::TEXT_META, 18.0).body()).color(|| tokens().danger).selectable().shrink(1.0).grow();
    row().align(Align::Center).gap(8.0).shrink(0.0).pad_each(PANEL_X, 4.0, 14.0, 8.0).role(Role::Alert).child(line).children(dismiss)
}

/// A report scrolls inside the pane at its full height, independently of the chat.
fn html(app: App, file: HtmlDocumentFile) -> El {
    let page = Page::new(app, format!("document:{}", next_number()), SurfaceKind::Document(file.src.clone()));
    let missing = signal(false);
    let own = page.clone();
    page.on_message(move |said| match said["type"].as_str().unwrap_or_default() {
        "ready" => own.message(json!({ "type": "init", "theme": untrack(viz_theme), "state": Value::Null })),
        "missing" => missing.set(true),
        _ => {}
    });
    follow_theme(&page);
    let error = page.error();
    let gone = memo(move || missing.get() || error.get().is_some());
    let own = page.clone();
    // It is asked for anew each time it is opened, so the service need not keep this one.
    on_cleanup(move || own.close());

    let (folder, outside, again) = (file.path.clone(), file.path.clone(), file.path.clone());
    let name = name_button(&file.name, format!("Show in folder \u{b7} {}", file.path), Some(icons::FOLDER_OPEN), None, move || {
        app.open_document_externally(&folder, &FileLinkAction::Folder);
    });
    let bar = toolbar().children([
        name,
        col().grow(),
        tool("Reload document", icons::REFRESH_CW).on_click(move || app.open_document(&again, None, None)).el(),
        tool("Open with default app", icons::EXTERNAL_LINK).on_click(move || app.open_document_externally(&outside, &FileLinkAction::App)).el(),
        tool("Close document", icons::X).on_click(move || app.close_document()).el(),
    ]);
    let frame = col().grow().min_h(0.0).swap(gone, move |gone| {
        if gone {
            let name = file.name.clone();
            return error_line(move || format!("Couldn\u{2019}t load {name}. Reload to try again."), None);
        }
        page.view(file.name.clone(), signal(true), || true).grow().bg(|| tokens().background)
    });
    col().fill().children([bar, frame])
}

/// Nothing open: the chat folder's documents, and a way to open any other.
fn list(app: App, error: Signal<Option<String>>) -> El {
    let target = memo(move || app.active_target());
    // Another folder starts over, without the filter of the last.
    col().fill().dynamic(move || {
        let target = target.get();
        untrack(|| vec![list_of(app, target, error)])
    })
}

fn list_of(app: App, target: Option<DirTarget>, error: Signal<Option<String>>) -> El {
    let (files, query) = (signal(None::<Vec<String>>), signal(String::new()));
    match &target {
        None => files.set(Some(Vec::new())),
        Some(target) => app.list_documents(target).then(move |found| files.set(Some(found.unwrap_or_default()))),
    }
    let shown = memo(move || {
        let query = query.get().to_lowercase();
        let all = files.get().unwrap_or_default();
        let fits = |file: &String| query.split_whitespace().all(|word| file.to_lowercase().contains(word));
        all.into_iter().filter(fits).collect::<Vec<_>>()
    });
    let hint = rich(move || {
        let strong = SpanStyle { color: Some(tokens().foreground), ..SpanStyle::default() };
        Rich::new().text("Select PDF text or drag a box, then choose ").span("Ask about this", strong).text(".")
    });
    let intro = col().gap(4.0).shrink(0.0).align(Align::Start).pad_each(PANEL_X, 8.0, PANEL_X, 12.0).children([
        words("Open a PDF or HTML file", Type::new(size::TEXT_TITLE, 20.0).body().weight(size::MEDIUM)).color(|| tokens().foreground),
        hint.typed_ui().color(|| tokens().muted),
    ]);
    let many = memo(move || files.with(|files| files.as_ref().is_some_and(|files| files.len() > 8)));
    let filter = move || {
        let line = col().h(1.0).pin(Some(0.0), None, Some(0.0), Some(0.0)).bg(|| tokens().hairline);
        let field = TextField::new(query).inline().label("Filter documents").hint("Filter documents").plain_hint().el().grow().min_w(0.0);
        let bar = row().align(Align::Center).gap(6.0).h(36.0).pad_each(0.0, 0.0, 0.0, 5.0);
        let bar = bar.children([icon(icons::SEARCH, 14.0).color(|| tokens().muted), field, line]);
        col().shrink(0.0).pad_each(PANEL_X, 0.0, PANEL_X, 8.0).child(bar)
    };

    #[derive(Clone, Copy, PartialEq, Eq, Hash)]
    enum Found {
        Looking,
        Nothing,
        Filtered,
        Rows,
    }
    let found = memo(move || match files.get() {
        None => Found::Looking,
        Some(files) if files.is_empty() => Found::Nothing,
        Some(_) if shown.get().is_empty() => Found::Filtered,
        Some(_) => Found::Rows,
    });
    let here = target.is_some();
    let say = |says: &str| words(says.to_owned(), Type::UI).color(|| tokens().muted).shrink(1.0);
    let note = move |after: Option<El>, says: &str| {
        row().align(Align::Center).gap(8.0).pad(8.0, 12.0).role(Role::Status).child(say(says)).children(after)
    };
    let rows = col().swap(found, move |found| match found {
        Found::Looking => status(14.0, "Looking for documents\u{2026}".to_owned(), 8.0).role(Role::Status),
        Found::Nothing if here => note(None, "No PDFs or HTML files in this chat's folder."),
        Found::Nothing => note(None, "Open a document from anywhere on this computer."),
        Found::Filtered => note(Some(Button::new("Clear filter").on_click(move || query.set(String::new())).el()), "No matching documents."),
        Found::Rows => {
            let target = target.clone();
            col().each(shown, String::clone, move |file| {
                let target = target.clone();
                document_row(&file.peek(), move |file| app.open_document(file, target.clone(), None))
            })
        }
    });
    let rows = scroller(rows.pad_each(12.0, 0.0, 12.0, 8.0), Bar::PAGE).el.grow().min_h(0.0).role(Role::Group).label("Documents");
    let browse = move || {
        app.pick_document().then(move |path| {
            if let Ok(Some(path)) = path {
                app.open_document(&path, None, None);
            }
        });
    };
    let foot = row().shrink(0.0).pad_each(PANEL_X, 8.0, PANEL_X, 16.0).child(Button::new("Open a document\u{2026}").icon(icons::FOLDER_OPEN, 14.0).on_click(browse).el());
    let failed = memo(move || error.get().is_some());
    col().fill().children([
        intro,
        col().shrink(0.0).child_if(failed, move || error_line(move || error.get().unwrap_or_default(), None)),
        col().shrink(0.0).child_if(many, filter),
        rows,
        foot,
    ])
}

fn document_row(file: &str, open: impl Fn(&str) + 'static) -> El {
    let (folder, name) = match file.rfind('/') {
        Some(at) => (&file[..at], &file[at + 1..]),
        None => ("", file),
    };
    let (folder, name, own) = (folder.to_owned(), name.to_owned(), file.to_owned());
    let row = item_button(Kind::Row, false, move || open(&own), move |_| {
        let name = words(name, Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground).one_line().ellipsis(Ellipsis::End).shrink(0.0).max_w(Len::Part(0.7));
        let mut all = vec![icon(icons::FILE_TEXT, 16.0).color(|| tokens().muted).shrink(0.0), name];
        if !folder.is_empty() {
            // The end of a folder says more than its start.
            let folder = words(folder, Type::new(size::TEXT_META, 20.0)).color(|| tokens().muted).one_line().ellipsis(Ellipsis::Start).text_align(1.0);
            all.push(folder.grow().min_w(0.0));
        }
        all
    });
    row.gap(16.0).h(size::ITEM_HEIGHT).pad(8.0, 0.0).shrink(0.0).title(file.to_owned())
}

trait Ui {
    fn typed_ui(self) -> El;
}
impl Ui for El {
    fn typed_ui(self) -> El {
        klein_look::Typed::typed(self, Type::UI)
    }
}
