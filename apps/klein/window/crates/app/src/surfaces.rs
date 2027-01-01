//! What the service draws for the window (main/native-surfaces.ts): pages of the web, whose pictures arrive as events
//! while pointer, keys and text go back, and pages of PDF documents, one picture per question.

use std::collections::HashMap;

use klein_wire::{Args, Bytes, PanelBrowserAction, PanelBrowserState};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::App;
use crate::ask::Ask;

/// A page, and where it comes from: a web address, a `klein-viz:` URL, or the page itself.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SurfaceKind {
    Browser(String),
    Visualization(String),
    Document(String),
    Html(String),
    /// A `klein-media:` or web address, played with the browser's controls.
    Video(String),
    /// A remote screen, drawn from the frames it is sent.
    Screen,
}

/// In logical pixels, and how many of the screen's go to one of them.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct SurfaceSize {
    pub width: f32,
    pub height: f32,
    pub scale: f32,
}

/// The part of the picture that changed: blue, green, red and alpha, the colours multiplied by it, in device pixels.
#[derive(Debug, Clone, Deserialize)]
pub struct SurfaceFrame {
    pub width: u32,
    pub height: u32,
    /// x, y, width and height.
    pub dirty: [u32; 4],
    pub pixels: Bytes,
}

/// Where a page was clicked with the right button, and what can be done there.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct SurfaceContext {
    pub x: f32,
    pub y: f32,
    pub editable: bool,
    pub selection: String,
    /// A web address, or nothing.
    pub link: String,
    pub can: SurfaceContextCan,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SurfaceContextCan {
    pub cut: bool,
    pub copy: bool,
    pub paste: bool,
    pub select_all: bool,
}

#[derive(Debug, Clone)]
pub enum SurfaceEvent {
    Frame(SurfaceFrame),
    /// By its name in CSS.
    Cursor(String),
    State(PanelBrowserState),
    /// What a visualization says to its chat.
    Message(Value),
    Context(SurfaceContext),
    /// The service let go of it while it was out of sight; it has to be opened again.
    Closed,
}

/// Something with the id of the surface it is about.
#[derive(Deserialize)]
struct Of<T> {
    id: String,
    #[serde(flatten)]
    what: T,
}

#[derive(Deserialize)]
struct Cursor {
    cursor: String,
}

#[derive(Deserialize)]
struct Message {
    message: Value,
}

#[derive(Deserialize)]
struct Nothing {}

/// In CSS pixels.
#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
pub struct PdfPageSize {
    pub width: f64,
    pub height: f64,
}

#[derive(Deserialize)]
struct PdfOpened {
    pages: Vec<PdfPageSize>,
}

/// Blue, green, red and alpha.
#[derive(Debug, Clone, Deserialize)]
pub struct PdfPicture {
    pub width: u32,
    pub height: u32,
    pub pixels: Bytes,
}

/// The text of a page as pdf.js gives it, with the matrix from its units to CSS pixels.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default)]
pub struct PdfText {
    pub transform: [f64; 6],
    pub items: Vec<PdfTextItem>,
    pub styles: HashMap<String, PdfTextStyle>,
}

/// A run of text. Marks between runs come as one without text.
#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PdfTextItem {
    pub str: String,
    pub transform: [f64; 6],
    pub width: f64,
    pub height: f64,
    pub font_name: String,
    #[serde(rename = "hasEOL")]
    pub has_eol: bool,
}

#[derive(Debug, Clone, Default, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct PdfTextStyle {
    pub font_family: String,
    pub ascent: Option<f64>,
    pub descent: Option<f64>,
    pub vertical: bool,
}

impl App {
    /// The surface's page, made if it isn't there; asked for again it comes back into view and sends its whole picture.
    pub fn surface_open(
        self,
        id: &str,
        kind: &SurfaceKind,
        size: SurfaceSize,
    ) -> Ask<PanelBrowserState> {
        let (kind, source, from) = match kind {
            SurfaceKind::Browser(url) => ("browser", "url", url.as_str()),
            SurfaceKind::Visualization(url) => ("viz", "url", url.as_str()),
            SurfaceKind::Document(url) => ("document", "url", url.as_str()),
            SurfaceKind::Html(html) => ("html", "html", html.as_str()),
            SurfaceKind::Video(url) => ("video", "url", url.as_str()),
            SurfaceKind::Screen => ("screen", "url", ""),
        };
        let mut page = json!({
            "id": id, "kind": kind, "width": size.width, "height": size.height, "scale": size.scale,
        });
        page[source] = Value::from(from);
        self.ask(self.klein.ask("surface:open", Args::new().with(page)))
    }

    pub fn surface_resize(self, id: &str, size: SurfaceSize) {
        self.tell_surface(
            "surface:resize",
            json!({
                "id": id, "width": size.width, "height": size.height, "scale": size.scale,
            }),
        );
    }

    /// One `SurfaceInput` of main/native-surfaces.ts.
    pub fn surface_input(self, id: &str, event: Value) {
        self.tell_surface("surface:input", json!({ "id": id, "event": event }));
    }

    /// A page out of sight is kept but not drawn.
    pub fn surface_show(self, id: &str, visible: bool) {
        self.tell_surface("surface:show", json!({ "id": id, "visible": visible }));
    }

    pub fn surface_close(self, id: &str) {
        self.tell_surface("surface:close", json!({ "id": id }));
    }

    /// The chat's theme and saved state for a visualization.
    pub fn surface_message(self, id: &str, message: Value) {
        self.tell_surface("surface:message", json!({ "id": id, "message": message }));
    }

    pub fn surface_navigate(
        self,
        id: &str,
        action: &PanelBrowserAction,
        url: Option<&str>,
    ) -> Ask<Option<PanelBrowserState>> {
        let mut what = json!({ "id": id, "action": action });
        if let Some(url) = url {
            what["url"] = Value::from(url);
        }
        self.ask(self.klein.ask("surface:navigate", Args::new().with(what)))
    }

    fn tell_surface(self, channel: &str, what: Value) {
        self.klein.tell(channel, Args::new().with(what));
    }

    /// Hears what happens to one surface, in the order it happened, for as long as the scope it is called in is there.
    pub fn on_surface(self, id: &str, heard: impl Fn(SurfaceEvent) + 'static) {
        let id = id.to_owned();
        self.hear_here(
            move |klein, tell| {
                let tell = std::sync::Arc::new(tell);
                macro_rules! hear {
                    ($channel:literal, $what:ty, $event:expr) => {{
                        let (id, tell) = (id.clone(), tell.clone());
                        klein.listen($channel, move |event: Of<$what>| {
                            if event.id == id {
                                tell($event(event.what));
                            }
                        })
                    }};
                }
                let all = [
                    hear!("klein:surface-frame", SurfaceFrame, SurfaceEvent::Frame),
                    hear!("klein:surface-cursor", Cursor, |of: Cursor| {
                        SurfaceEvent::Cursor(of.cursor)
                    }),
                    hear!("klein:surface-message", Message, |of: Message| {
                        SurfaceEvent::Message(of.message)
                    }),
                    hear!(
                        "klein:surface-context",
                        SurfaceContext,
                        SurfaceEvent::Context
                    ),
                    hear!("klein:surface-closed", Nothing, |_| SurfaceEvent::Closed),
                ];
                let (id, tell) = (id.clone(), tell.clone());
                let state = klein.listen("klein:surface-state", move |state: PanelBrowserState| {
                    if state.id == id {
                        tell(SurfaceEvent::State(state));
                    }
                });
                klein_wire::Subscription::new(move || drop((all, state)))
            },
            heard,
        );
    }

    /// An image the chat shows, by the `klein-media:` or web address a page would load it from.
    pub fn read_media(self, source: &str) -> Ask<Bytes> {
        let args = Args::new().with(json!({ "source": source }));
        self.ask(self.klein.ask("media:read", args))
    }

    /// Every page's size. Fails with "password" for a locked document.
    pub fn pdf_open(self, id: &str, bytes: Bytes) -> Ask<Vec<PdfPageSize>> {
        let args = Args::new().object(|o| o.put("id", id).put("bytes", bytes));
        let opened = self.ask(self.klein.ask::<PdfOpened>("pdf:open", args));
        self.run_for(async move { Ok(opened.await?.pages) })
    }

    /// A page, or a part of it in fractions (x, y, width, height), with `scale` device pixels to a CSS pixel.
    pub fn pdf_render(
        self,
        id: &str,
        page: usize,
        scale: f64,
        region: Option<[f64; 4]>,
    ) -> Ask<PdfPicture> {
        let mut what = json!({ "id": id, "page": page, "scale": scale });
        if let Some([x, y, width, height]) = region {
            what["region"] = json!({ "x": x, "y": y, "width": width, "height": height });
        }
        self.ask(self.klein.ask("pdf:render", Args::new().with(what)))
    }

    pub fn pdf_text(self, id: &str, page: usize) -> Ask<PdfText> {
        let what = json!({ "id": id, "page": page });
        self.ask(self.klein.ask("pdf:text", Args::new().with(what)))
    }

    pub fn pdf_close(self, id: &str) {
        self.klein
            .tell("pdf:close", Args::new().with(json!({ "id": id })));
    }
}
