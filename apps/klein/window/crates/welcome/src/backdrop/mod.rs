//! The picture behind the window, `backdrop.tsx`: drawn as it is or in letters, and worked out away from the window's own
//! thread. What lies on it, the glass of the list and the soft band of a chat, belongs to the surfaces themselves.

mod drawing;

use hayai::*;
use klein_app::{App, presets::backdrop_active};
use klein_look::motion::{EASE, SLOW};
use klein_look::tokens;
use klein_wire::{BackdropRendering, BackdropSetting, BackdropStyle, Bytes};
use std::{cell::{Cell, RefCell}, rc::Rc, sync::Arc, time::Duration};

use crate::parts::{hidden, peek};
use crate::pixels::Bitmap;
use drawing::Rgb;

/// Quiet time after the last resize, so that a drag draws once.
const SETTLE: Duration = Duration::from_millis(150);

/// Whether there is a picture behind the window: what lies on it is glass then.
pub fn has_backdrop(app: App) -> bool {
    app.settings.with(|settings| backdrop_active(&settings.backdrop))
}

/// Fills what it is in, which is the whole window.
pub fn backdrop(app: App) -> El {
    let shown = memo(move || has_backdrop(app));
    hidden(col())
        .click_through()
        .pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0))
        .child_if(shown, move || picture_of(app))
}

/// A small JPEG of a picture of the library and the picture's size, for one the service can't read itself: what
/// `App::save_backdrop_thumb` wants. `None` when it can't be read here either.
pub fn backdrop_thumbnail(app: App, id: &str, done: impl FnOnce(Option<(Bytes, String)>) + 'static) {
    app.read_backdrop(id).then(move |bytes| match bytes {
        Ok(Some(bytes)) => background(
            move || drawing::thumbnail(&bytes).map(|(jpeg, size)| (Bytes::from(jpeg), size)),
            done,
        ),
        _ => done(None),
    });
}

/// Work on another thread of which only the newest counts. While some is done nothing else begins, and then only what was
/// asked last.
struct Newest<T: 'static>(Rc<Work<T>>);

struct Work<T: 'static> {
    out: Signal<Option<Arc<T>>>,
    busy: Cell<bool>,
    waits: RefCell<Option<Job<T>>>,
    gone: Cell<bool>,
}
type Job<T> = Box<dyn FnOnce() -> T + Send>;

impl<T: 'static> Clone for Newest<T> {
    fn clone(&self) -> Self {
        Newest(self.0.clone())
    }
}

impl<T: Send + Sync + 'static> Newest<T> {
    fn new() -> Self {
        let all = Newest(Rc::new(Work { out: signal(None), busy: Cell::default(), waits: RefCell::default(), gone: Cell::default() }));
        let own = all.clone();
        on_cleanup(move || own.0.gone.set(true));
        all
    }

    fn ask(&self, work: impl FnOnce() -> T + Send + 'static) {
        if self.0.busy.get() {
            *self.0.waits.borrow_mut() = Some(Box::new(work));
            return;
        }
        self.0.busy.set(true);
        let own = self.clone();
        background(work, move |done| {
            own.0.busy.set(false);
            if own.0.gone.get() {
                return;
            }
            own.0.out.update(|out| *out = Some(Arc::new(done)));
            if let Some(next) = own.0.waits.take() {
                own.ask(next);
            }
        });
    }
}

fn parts(color: Color) -> Rgb {
    let [red, green, blue, _] = color.0.to_le_bytes();
    [red, green, blue]
}

fn picture_of(app: App) -> El {
    let look = memo(move || app.settings.with(|settings| settings.backdrop.clone()));
    let scale = klein_look::scale();
    let image = image_of(app, look);
    let size = settled_size();

    // The drawing alone, which a change of strength, dimming or theme leaves as it is.
    let drawing = Newest::<(Bitmap, f32)>::new();
    #[derive(Clone, PartialEq)]
    struct How {
        look: BackdropSetting,
        size: (u32, u32),
        ink: Rgb,
        dark: bool,
        ratio: f32,
    }
    let how = memo(move || {
        let look = BackdropSetting { strength: 0.0, dim: 0.0, ..look.get() };
        let ascii = look.rendering == BackdropRendering::Ascii;
        let t = tokens();
        How {
            size: size.get(),
            ink: if ascii && look.style == BackdropStyle::Mono { parts(t.foreground) } else { [0; 3] },
            dark: ascii && t.dark,
            ratio: scale.get(),
            look,
        }
    });
    let ask = drawing.clone();
    effect(move || {
        let (Some(image), how) = (image.get(), how.get()) else { return };
        if how.size.0 == 0 || how.size.1 == 0 {
            return;
        }
        ask.ask(move || (drawing::render(&image, how.size, &how.look, how.ink, how.dark, how.ratio), how.ratio));
    });

    let laid = Newest::<(Bitmap, f32)>::new();
    let (ask, drawn) = (laid.clone(), drawing.0.out);
    effect(move || {
        let Some(drawn) = drawn.get() else { return };
        let (strength, dim) = look.with(|look| (look.strength as f32, look.dim as f32));
        let ground = parts(tokens().background);
        ask.ask(move || {
            let (source, ratio) = &*drawn;
            (drawing::composite(source, (source.w, source.h), ground, strength, dim), *ratio)
        });
    });

    let laid = laid.0.out;
    let first = memo(move || laid.with(Option::is_some));
    col().child_if(first, move || {
        let from = move || {
            laid.with(|laid| {
                let (picture, _) = &**laid.as_ref().expect("there is one");
                ImageSource::rgba(picture.w as u32, picture.h as u32, picture.data.clone())
            })
        };
        let shown = image_el(from);
        // As large as it was drawn for: the old one is never stretched while a new one is on its way.
        effect(move || {
            laid.with(|laid| {
                if let Some(laid) = laid {
                    let (picture, ratio) = &**laid;
                    shown.size(picture.w as f32 / ratio, picture.h as f32 / ratio);
                }
            });
        });
        if reduced_motion() { shown } else { shown.play(EASE.from(Motion::NONE.opacity(0.0), SLOW)) }
    })
}

fn image_el(from: impl Fn() -> ImageSource + 'static) -> El {
    image(from)
        .fit(Fit::Fill)
        .placeholder(Color::CLEAR)
        .pin(Some(0.0), Some(0.0), None, None)
}

/// The chosen picture. The old one stays until the new one is read, and is kept for who goes back to it.
fn image_of(app: App, look: Signal<BackdropSetting>) -> Signal<Option<Arc<Bitmap>>> {
    let image = signal(None::<Arc<Bitmap>>);
    let kept: Rc<RefCell<Vec<(String, Arc<Bitmap>)>>> = Rc::default();
    let wanted = Rc::new(RefCell::new(String::new()));
    let gone = Rc::new(Cell::new(false));
    let own = gone.clone();
    on_cleanup(move || own.set(true));
    let chosen = memo(move || look.with(|look| look.image.clone()));
    effect(move || {
        let id = chosen.get();
        wanted.borrow_mut().clone_from(&id);
        let known = kept.borrow().iter().find(|(key, _)| *key == id).map(|(_, known)| known.clone());
        if known.is_some() {
            return image.set(known);
        }
        let (kept, wanted, gone) = (kept.clone(), wanted.clone(), gone.clone());
        app.read_backdrop(&id).then(move |bytes| {
            let show = move |read: Option<Bitmap>| {
                if gone.get() || *wanted.borrow() != id {
                    return;
                }
                let read = read.map(Arc::new);
                let mut kept = kept.borrow_mut();
                // Only the one it replaces, besides itself.
                let over = kept.len().saturating_sub(1);
                kept.drain(..over);
                kept.extend(read.clone().map(|read| (id, read)));
                image.set(read);
            };
            match bytes {
                Ok(Some(bytes)) => background(move || drawing::read(&bytes), show),
                _ => show(None),
            }
        });
    });
    image
}

/// The window's size in whole points, once it has come to rest.
fn settled_size() -> Signal<(u32, u32)> {
    let now = window_size(this_window());
    let whole = |(w, h): (f32, f32)| (w.round().max(0.0) as u32, h.round().max(0.0) as u32);
    let settled = signal(peek(now, |now| whole(*now)));
    let timer: Rc<RefCell<Option<Timer>>> = Rc::default();
    effect(move || {
        let to = whole(now.get());
        if let Some(timer) = timer.take() {
            timer.stop();
        }
        if to != settled.peek() {
            *timer.borrow_mut() = Some(after(SETTLE, move || settled.set(to)));
        }
    });
    settled
}
