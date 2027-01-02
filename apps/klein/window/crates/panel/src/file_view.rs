//! A file of the folder in a tab of its own: read only, in colour, Markdown also as a page and pictures as pictures.

use std::cell::Cell;
use std::rc::Rc;

use hayai::*;
use klein_app::App;
use klein_kit::{Bar, Button, CopyButton, Segment, Size, Tip, Variant, beside_bars, scrollbar, segmented_tight};
use klein_look::icons;
use klein_look::{Type, size, tokens, words};
use klein_model::files_tree::{extension, file_name, size_label};
use klein_model::panel_surfaces::PanelAction;
use klein_prose::{Code, Hooks, Look, code_lines, known, markdown};
use klein_wire::{Bytes, DirTarget, PanelFile};

use crate::files::files_note;
use crate::parts::*;

/// Colouring past this much text costs more than it gives.
const MAX_COLOURED: usize = 200_000;
/// Lines drawn before "Show all".
const FIRST_LINES: usize = 4_000;
/// How many line numbers are one element, as many as lines of the text are.
const TOGETHER: usize = 40;

/// Markdown as a page is set in the type of the window.
const PAGE: Look = Look { ty: ROW.body(), ..Look::REPLY };

fn language(path: &str) -> Option<String> {
    let own = extension(path);
    let name = match own.as_str() {
        "tsx" | "ts" | "mts" | "cts" => "typescript",
        "jsx" | "mjs" | "cjs" => "javascript",
        "yml" => "yaml",
        "h" => "c",
        "hpp" => "cpp",
        "rs" => "rust",
        "py" => "python",
        "rb" => "ruby",
        "sh" | "zsh" => "bash",
        "md" | "mdx" => "markdown",
        "kt" => "kotlin",
        "toml" => "ini",
        "html" | "svg" => "xml",
        other => other,
    };
    (!name.is_empty() && known(name)).then(|| name.to_owned())
}

#[derive(Clone, PartialEq, Eq, Hash, Debug)]
enum Shown {
    Failed(String),
    Loading,
    Image,
    Binary,
    Page,
    Source,
}

pub fn file_view(app: App, target: DirTarget, id: String, path: String) -> El {
    let (file, picture, error) = (signal(None::<Rc<PanelFile>>), signal(None::<Bytes>), signal(None::<String>));
    let kind = extension(&path);
    let is_image = matches!(kind.as_str(), "png" | "jpg" | "jpeg" | "gif" | "webp");
    let is_markdown = matches!(kind.as_str(), "md" | "mdx");
    let (page, all) = (signal(is_markdown), signal(false));

    let asked = Rc::new(Cell::new(0u64));
    let (own, name) = (asked.clone(), path.clone());
    effect(move || {
        app.side_version();
        let turn = own.get() + 1;
        own.set(turn);
        error.set(None);
        let asked = own.clone();
        if is_image {
            app.read_tool_image(&target, &name).then(move |read| {
                if asked.get() != turn {
                    return;
                }
                match read {
                    Ok(Some(image)) => picture.set(Some(image.bytes)),
                    Ok(None) => error.set(Some("This image can't be shown here.".to_owned())),
                    Err(why) => error.set(Some(why)),
                }
            });
        } else {
            app.read_panel_file(&target, &name).then(move |read| {
                if asked.get() != turn {
                    return;
                }
                match read {
                    Ok(read) => file.set(Some(Rc::new(read))),
                    Err(why) => error.set(Some(why)),
                }
            });
        }
    });
    on_cleanup(move || asked.set(u64::MAX));

    let shown = memo(move || {
        if let Some(why) = error.get() {
            Shown::Failed(why)
        } else if picture.with(Option::is_some) {
            Shown::Image
        } else {
            file.with(|file| match file {
                None => Shown::Loading,
                Some(file) if file.binary => Shown::Binary,
                Some(_) if page.get() => Shown::Page,
                Some(_) => Shown::Source,
            })
        }
    });
    let count = memo(move || file.with(|file| file.as_ref().map_or(0, |file| file.text.split('\n').count())));
    let drawn = memo(move || if all.get() { count.get() } else { count.get().min(FIRST_LINES) });
    let edit = {
        let path = path.clone();
        move || app.open_active_file(Some(&path))
    };

    // Scrolling or selecting in a file only looked at keeps its tab.
    let kept = Rc::new(Cell::new(false));
    let keep = move || {
        if !kept.replace(true) {
            app.panel_action(&PanelAction::Keep(id.clone()), None);
        }
    };

    let has = memo(move || file.with(Option::is_some));
    let (folder, base) = path.split_at(path.rfind('/').map_or(0, |at| at + 1));
    let open = edit.clone();
    let bar = row().h(44.0).shrink(0.0).gap(4.0).align(Align::Center).pad_each(EDGE, 4.0, 14.0, 9.0).children([
        row().grow().min_w(0.0).label(path.clone()).title(path.clone()).children([
            row().shrink(1.0).min_w(0.0).child(words(folder.to_owned(), ROW.body()).color(muted).one_line()),
            words(base.to_owned(), ROW.body()).color(foreground).one_line().shrink(0.0),
        ]),
        row().shrink(0.0).child_if(has, move || {
            let text = move || file.with(|file| file.as_ref().map_or(String::new(), |file| size_label(file.size)));
            row().pad_each(0.0, 0.0, 8.0, 0.0).child(words(text, SMALL).color(muted).one_line())
        }),
    ]);
    if is_markdown {
        bar.child(row().shrink(0.0).child_if(has, move || {
            let options = vec![Segment::new(true, "Page"), Segment::new(false, "Source")];
            let modes = segmented_tight(options, move || page.get(), || false, move |to| page.set(to));
            row().pad_each(0.0, 0.0, 4.0, 0.0).child(modes.label("Markdown view"))
        }));
    }
    let own = path.clone();
    bar.children([
        CopyButton::new("Copy path", move || Some(own.clone())).size(Size::Sm).el(),
        small_icon("Open in editor", icons::CODE2, 14.0).on_click(open).el(),
        col().click_through().pin(Some(0.0), None, Some(0.0), Some(0.0)).h(1.0).bg(|| tokens().hairline),
    ]);

    let name = path.clone();
    let inside = col().each(
        move || vec![shown.get()],
        Clone::clone,
        move |shown| match shown.peek() {
            Shown::Failed(why) => empty(why.clone()).role(Role::Alert).label(why),
            Shown::Loading => empty("Loading file\u{2026}").role(Role::Status).label("Loading file\u{2026}"),
            Shown::Image => {
                // It keeps its own size, and is made smaller where there is no room for that.
                let own = move || ImageSource::from(picture.with(|picture| picture.as_ref().map_or(vec![], |bytes| bytes.to_vec())));
                col().grow().center().pad(20.0, 20.0).child(
                    image(own).fit(Fit::Contain).max_w(Len::Part(1.0)).radius(size::RADIUS_MD).role(Role::Image).label(file_name(&name).to_owned()),
                )
            }
            Shown::Binary => {
                let size = file.with_peek(|file| file.as_ref().map_or(0.0, |file| file.size));
                empty_box(col().align(Align::Start).children([
                    empty_words(format!("{} isn't text ({}).", file_name(&name), size_label(size))),
                    Button::new("Open it in your editor").size(Size::Sm).variant(Variant::Link).on_click(edit.clone()).el(),
                ]))
            }
            Shown::Page => {
                let text = move || file.with(|file| file.as_ref().map_or_else(|| Rc::from(""), |file| Rc::from(file.text.as_str())));
                let hooks = Hooks {
                    open_web: Rc::new(move |url| app.panel_action(&PanelAction::OpenBrowser { url: Some(url.to_owned()), reuse: false }, None)),
                    ..Hooks::default()
                };
                // 72 characters, each as wide as a nought.
                col().max_w(72.0 * 0.6221 * PAGE.ty.size).pad_each(EDGE, 16.0, EDGE, 32.0).selectable().label("Page").child(markdown(text, || false, PAGE, hooks))
            }
            Shown::Source => source(file, name.clone(), drawn),
        },
    );
    let more = memo(move || has.get() && !page.get() && !all.get() && count.get() > FIRST_LINES && !file.with(|file| file.as_ref().is_some_and(|file| file.binary)));
    inside.child_if(more, move || {
        row().pad(EDGE, 8.0).child(
            Button::new(move || format!("Show all {} lines", grouped(count.get()))).size(Size::Sm).variant(Variant::Link).on_click(move || all.set(true)).el(),
        )
    });
    inside.child_if(memo(move || file.with(|file| file.as_ref().is_some_and(|file| file.truncated))), move || {
        let read = file.with_peek(|file| file.as_ref().map_or(0, |file| file.text.encode_utf16().count()));
        files_note(format!("Only the first {} of this file is shown.", size_label(read as f64)))
    });

    let view = col().scroll().scroll_x().scrollbars(Bars::Never).fill().focusable().role(Role::ScrollArea).label(path).child(inside.min_h(Len::Part(1.0)));
    let (at, scrolled) = (view.scrolled(), keep.clone());
    effect(move || {
        if at.get() != (0.0, 0.0) {
            untrack(&scrolled);
        }
    });
    view.on_event(move |event| {
        if matches!(event, Event::Up(_)) && selected_text().is_some_and(|text| !text.is_empty()) {
            keep();
        }
        false
    });
    col().grow().min_h(0.0).children([bar, col().grow().min_h(0.0).children([beside_bars(view, Bar::PAGE), scrollbar(view, Bar::PAGE)])])
}

fn source(file: Signal<Option<Rc<PanelFile>>>, path: String, drawn: Signal<usize>) -> El {
    let code = memo(move || {
        let drawn = drawn.get();
        Read(file.with(|file| {
            let text = file.as_ref().map_or("", |file| file.text.as_str());
            let end = text.match_indices('\n').nth(drawn.max(1) - 1).map_or(text.len(), |(at, _)| at);
            let text = &text[..end];
            let coloured = text.encode_utf16().count() <= MAX_COLOURED;
            Rc::new(Code::of(text, language(&path).filter(|_| coloured).as_deref()))
        }))
    });
    let digits = move |from: usize, to: usize| (from..=to).map(|line| line.to_string()).collect::<Vec<_>>().join("\n");
    let blocks = move || (0..drawn.get().div_ceil(TOGETHER)).map(|at| (at * TOGETHER + 1, ((at + 1) * TOGETHER).min(drawn.get()))).collect::<Vec<_>>();
    let numbers = col().align(Align::End).pad_each(EDGE, 12.0, 4.0, 20.0).shrink(0.0).unselectable().semantics(|s| s.hidden = true).each(
        blocks,
        |(from, _)| *from,
        move |block| {
            text(move || block.with(|(from, to)| digits(*from, *to)))
                .text_as(|| TextStyle { align: 1.0, wrap: false, ..Type::CODE.tabular().style(tokens().muted) })
        },
    );
    row().align(Align::Start).selectable().label("Source").children([
        numbers,
        col().shrink(0.0).pad_each(16.0, 12.0, 20.0, 20.0).child(code_lines(memo(move || code.with(|code| code.0.clone())), signal(false), 2.0)),
    ])
}

/// Equal only when it is the same: comparing long files is not worth it.
#[derive(Clone)]
struct Read(Rc<Code>);
impl PartialEq for Read {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}
