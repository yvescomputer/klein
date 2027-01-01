//! What was said: the user's messages with what came along, the agent's replies, and what can be done with each.

use hayai::*;
use klein_app::SUMMARY_MIN_CHARS;
use klein_kit::{Button, CopyButton, Entry, IconButton, Kind, Menu, MenuItem, Size, TextField, Variant, At, item_button, underlined};
use klein_look::{Type, Typed, icons, icons::Icon, marks, size, tokens, words};
use klein_model::{
    document_links::{is_pdf_path, pdf_mentions}, item_words, shared::{mentions::{find_mentions, mentions_in}, passages::{SHORT, plain_prompt, short_passage}, references::{is_inline_reference, mention_label, reference_note, reference_text}},
};
use klein_prose::{Hooks, Look, markdown};
use klein_wire::{Attachment, AttachmentKind, FileLinkAction, Mention, MessageOrigin, Reference};
use std::{cell::Cell, path::PathBuf, rc::Rc};

use crate::{bits::*, cx::{Cx, It, Turn}, images, summary};

impl Cx {
    /// Quotes something in the next message.
    pub fn reply(&self, text: &str) {
        self.app.refer_to(&self.id, text);
    }
    /// Opens a file of the chat: as a link in a reply where `link` says what for, otherwise in the editor.
    pub fn open_file(&self, path: &str, link: Option<FileLinkAction>) {
        self.app.open_file(&self.id, Some(path), link.as_ref());
    }
}

/// Where the system's file manager is called what it is.
fn show_in_folder(platform: &str) -> &'static str {
    match platform {
        "darwin" => "Show in Finder",
        "win32" => "Show in File Explorer",
        _ => "Show in folder",
    }
}

/// A file link's right-click menu. Programs here can't open a file on another computer.
fn file_menu(cx: &Cx, path: &str, at: (f32, f32)) {
    let entry = |label: &str, action: FileLinkAction| {
        let (cx, path) = (cx.clone(), path.to_owned());
        Entry::Item(MenuItem::new(label, move || cx.open_file(&path, Some(action.clone()))))
    };
    let folder = cx.app.platform.with(|platform| show_in_folder(platform));
    if !cx.is(|facts| facts.local) {
        Menu::new(At::Point(at.0, at.1), [entry("Open", FileLinkAction::Open), entry("Copy path", FileLinkAction::Copy)]).open();
        return;
    }
    Menu::new(At::Point(at.0, at.1), [
        entry("Open", FileLinkAction::Open),
        entry("Open in editor", FileLinkAction::Editor),
        entry("Open with default app", FileLinkAction::App),
        entry(folder, FileLinkAction::Folder),
        Entry::Separator,
        entry("Copy path", FileLinkAction::Copy),
    ]).open();
}

/// What links, pictures and pages in this chat's texts do. `tip` is told what the link under the pointer says.
pub(crate) fn hooks(cx: &Cx, tip: Signal<String>) -> Hooks {
    let (local, files) = cx.facts.with(|facts| (facts.local, facts.local || facts.chat_id.is_some()));
    let (app, tab) = (cx.app, cx.id.clone());
    let (open, menu) = (cx.clone(), cx.clone());
    Hooks {
        open_file: files.then(|| Rc::new(move |path: &str| open.open_file(path, Some(FileLinkAction::Open))) as Rc<dyn Fn(&str)>),
        file_menu: files.then(|| Rc::new(move |path: &str, at| file_menu(&menu, path, at)) as Rc<dyn Fn(&str, (f32, f32))>),
        view_image: Some(Rc::new(move |name, source| if let Some(image) = klein_prose::data_picture(source) { images::view(app, name, image) })),
        viz: local.then(|| Rc::new(move |viz: &klein_prose::Viz| klein_web::visualization(app, &tab, &viz.source)) as Rc<dyn Fn(&klein_prose::Viz) -> El>),
        link_tip: Some(Rc::new(move |words, _| tip.set(words.unwrap_or_default()))),
        open_web: Rc::new(klein_kit::open_link),
        ..Hooks::default()
    }
}

/// Markdown of this chat.
pub(crate) fn prose(cx: &Cx, text: impl Fn() -> Rc<str> + 'static, streaming: impl Fn() -> bool + 'static, look: Look) -> El {
    let tip = signal(String::new());
    let hooks = hooks(cx, tip);
    klein_kit::Tip::title(col().min_w(0.0).child(markdown(text, streaming, look, hooks)), tip)
}

/// A reply, or what the agent says between its work, where `bar` is false.
pub(crate) struct Reply {
    /// What can be done with it is shown.
    pub bar: Signal<bool>,
    pub retry: Signal<bool>,
    /// The prompt whose turn a fork would end with.
    pub fork: Signal<Option<String>>,
    /// The pictures and pages its work looked at and made.
    pub boards: Option<Box<dyn Fn() -> El>>,
}

pub(crate) fn assistant(cx: &Cx, row: Signal<It>, with: Reply) -> El {
    let id = row.peek().id().to_owned();
    let text = memo(move || row.with(|item| Rc::<str>::from(item.assistant().map(|reply| reply.text.as_str()).unwrap_or_default())));
    let streaming = memo(move || row.with(|item| item.assistant().is_some_and(|reply| reply.streaming)));
    let ask = summary::Asking::new(cx, &id);
    let kept = memo(move || row.with(|item| item.assistant().and_then(|reply| reply.summary.clone())));
    let summing = memo(move || !streaming.get() && (kept.with(Option::is_some) || !ask.now.with(String::is_empty)));
    // Without a composer there is nowhere for a comment to go.
    let quote = cx.quote;
    let said = cx.notes.reply(&id, prose(cx, move || text.get(), move || streaming.get(), Look::REPLY), memo(move || !streaming.get() && quote.with(Option::is_some)));
    let all = col().role(Role::Group).label("Assistant reply").child(said);
    effect(move || {
        let busy = streaming.get();
        all.semantics(|s| s.busy = busy);
    });
    if let Some(boards) = with.boards {
        all.child_if(move || !streaming.get(), boards);
    }
    let me = cx.clone();
    all.child_if(summing, move || col().pad_each(0.0, 12.0, 0.0, 0.0).child(summary::card(&me, kept, ask, text)));
    let over = all.hovered();
    let (me, bar, retry, fork) = (cx.clone(), with.bar, with.retry, with.fork);
    let has = memo(move || bar.get() && !streaming.get() && (text.with(|text| !text.is_empty()) || retry.get()));
    let sums = memo(move || !summing.get() && text.with(|text| text.encode_utf16().count() >= SUMMARY_MIN_CHARS));
    all.child_if(has, move || {
        let (quote, again, branch) = (me.clone(), me.clone(), me.clone());
        let bar = actions(over, true);
        bar.child_if(move || text.with(|text| !text.is_empty()), move || {
            let quote = quote.clone();
            row_of([copy(move || text.get().to_string()), act("Reply to message", "Reply", icons::REPLY, move || quote.reply(&text.peek()))])
        });
        bar.child_if(retry, move || {
            let cx = again.clone();
            act("Retry message", "Retry", icons::ROTATE_CCW, move || cx.app.retry(&cx.id, None))
        });
        bar.child_if(move || fork.with(Option::is_some), move || {
            let cx = branch.clone();
            act("Fork from here", "Fork — a new chat that continues from here", icons::GIT_BRANCH, move || cx.app.fork_chat(&cx.id, fork.peek().as_deref()))
        });
        // Words, not an icon: no glyph says "summarize" as plainly. Gone while its card is showing, which has its own redo.
        bar.child_if(sums, move || {
            Button::new("TL;DR").name("Summarize this reply").tip("TL;DR — the text model sums the reply up").variant(Variant::Ghost).size(Size::Sm).on_click(move || ask.ask(&text.peek())).el()
        })
    });
    let all = cx.arrive(&id, cx.mark(&id, all));
    let room = col().child(all);
    effect(move || {
        room.pad_each(0.0, 0.0, 0.0, if bar.get() { 20.0 } else { 0.0 });
    });
    room
}

fn row_of(all: impl IntoIterator<Item = El>) -> El {
    row().children(all)
}

fn act(name: &str, tip: &str, icon: Icon, f: impl Fn() + 'static) -> El {
    IconButton::new(name.to_owned(), icon).size(Size::Sm).tip(tip.to_owned()).on_click(f).el()
}

fn copy(text: impl Fn() -> String + 'static) -> El {
    CopyButton::new("Copy message", move || Some(text())).size(Size::Sm).el()
}

/// The bar under a message, seen under the pointer and with the keyboard.
fn actions(over: Signal<bool>, left: bool) -> El {
    let bar = row().align(Align::Center).role(Role::Group).label("Message actions").unselectable();
    let (on, key) = (bar.hovered(), bar.focused_by_key());
    bar.opacity(move || if over.get() || on.get() || key.get() { 1.0 } else { 0.0 });
    if left { bar.pin(Some(-4.0), None, None, Some(-30.0)) } else { bar.pin(None, None, Some(-4.0), Some(-30.0)) }
}

/// What the user wrote, or another thread or Klein in their place; `steered` into the running turn or not.
#[derive(Clone, PartialEq, Default)]
struct Said {
    id: String,
    text: String,
    attachments: Vec<Attachment>,
    references: Vec<Reference>,
    from: Option<MessageOrigin>,
    steered: bool,
    /// A retried prompt rewinds to before its first attempt.
    turn: Option<String>,
}

pub(crate) fn user(cx: &Cx, turn: Signal<Turn>) -> El {
    let said = memo(move || turn.with(|turn| turn.user.as_ref().map(|item| {
        if let Some(user) = item.user() {
            Said {
                id: user.id.clone(), text: user.text.clone(), attachments: user.attachments.clone().unwrap_or_default(), references: user.references.clone().unwrap_or_default(),
                from: user.from.clone(), steered: false, turn: user.restore_turn_id.clone().or_else(|| user.turn_id.clone()),
            }
        } else if let Some(steer) = item.steer() {
            Said {
                id: steer.id.clone(), text: steer.text.clone(), attachments: steer.attachments.clone().unwrap_or_default(), references: steer.references.clone().unwrap_or_default(),
                from: steer.from.clone(), steered: true, turn: None,
            }
        } else {
            Said::default()
        }
    }).unwrap_or_default()));
    let first = said.peek();
    let id = first.id.clone();
    let report = first.from.as_ref().is_some_and(|from| from.report == Some(true));
    let theirs = first.from.is_some();
    let me = cx.clone();
    // What is being written goes on where the message was scrolled away meanwhile.
    let editing = cx.open.get(&format!("editing:{id}"), false);
    let facts = cx.facts;
    let can = memo(move || !theirs && said.with(|said| !said.steered) && facts.with(|facts| facts.live && facts.restoring.is_none()));
    let edits = memo(move || editing.get() && can.get());
    let inside = col().gap(if theirs { 6.0 } else { 8.0 }).align(if theirs { Align::Stretch } else { Align::End });
    let back = Rc::new(Cell::new(false));
    if report {
        inside.align(Align::Start).child(cx.mark(&id, reported(cx, &first)));
    } else {
        if let Some(from) = &first.from {
            inside.child(origin(cx, from, first.steered));
        } else if first.steered {
            inside.child(row().align(Align::Center).gap(6.0).children([
                klein_look::icon(icons::CORNER_DOWN_RIGHT, 12.0).color(muted), words("Steered while working", Type::META).color(muted),
            ]));
        }
        if !theirs {
            let (quotes, files) = (me.clone(), me.clone());
            inside.child(row().dynamic(move || said.with(|said| quoted(&quotes, said))).visible(move || said.with(|said| !above(said).is_empty())));
            inside.child_if(move || said.with(|said| !said.attachments.is_empty()), move || attachments(&files, &said.with(|said| said.attachments.clone())));
        }
        let (write, drawn) = (me.clone(), me.clone());
        let (back, name) = (back.clone(), id.clone());
        inside.child_if(edits, move || editor(&write, &name, said, editing, back.clone()));
        let name = id.clone();
        inside.child_if(move || !edits.get() && said.with(|said| !said.text.is_empty()), move || {
            let content = if theirs { prose(&drawn, move || said.with(|said| Rc::from(said.text.as_str())), || false, Look { ty: Type::new(size::TEXT_BODY, 22.0).body(), ink: klein_prose::Ink::Text }) } else { mentioned(&drawn, said) };
            let (cx, tall) = (drawn.clone(), content.measured());
            drawn.mark(&name, folded(&cx, &name, 12.0, 22.0, move |body, more| {
                let bubble = col().min_w(0.0).radius(size::CARD_RADIUS).children([body, more]);
                if theirs {
                    return bubble.pad(14.0, 10.0).bg(|| tokens().well);
                }
                // In the page a message with a line that had to be broken is as wide as it may be, not as its longest line.
                let broken = memo(move || tall.get().1 > 22.0 * said.with(|said| said.text.split('\n').count()) as f32 + 1.0);
                effect(move || {
                    bubble.w(if broken.get() { Len::Part(1.0) } else { Len::Auto });
                    inside.w(if broken.get() { Len::Part(1.0) } else { Len::Auto });
                });
                bubble.pad(14.0, 9.0).bg(|| tokens().message_surface)
            }, content))
        });
    }
    let all = col().role(Role::Group).label(if theirs { "Thread message" } else { "Your message" }).child(inside);
    effect(move || {
        // The field takes all the room a message can have.
        inside.w(if theirs || edits.get() { Len::Part(1.0) } else { Len::Auto });
    });
    let over = all.hovered();
    let rewinds = memo(move || facts.with(|facts| facts.live && !facts.running && facts.local && facts.restoring.is_none()) && me.restorable(&said.with(|said| said.id.clone())) && said.with(|said| said.turn.is_some() && !said.steered));
    let me = cx.clone();
    let back = back.clone();
    let has = memo(move || !report && !edits.get() && (can.get() || rewinds.get() || said.with(|said| !said.text.is_empty())));
    all.child_if(has, move || {
        let bar = actions(over, theirs);
        let (quote, again) = (me.clone(), me.clone());
        let plain = move || said.with(|said| plain_prompt(&said.text, &said.references));
        bar.child_if(move || said.with(|said| !said.text.is_empty()), move || {
            let quote = quote.clone();
            row_of([copy(plain), act("Reply to message", "Reply", icons::REPLY, move || quote.reply(&untrack(plain)))])
        });
        let back = back.clone();
        bar.child_if(can, move || {
            let cx = again.clone();
            let start = cx.texts.get(&format!("draft:{}", said.with(|said| said.id.clone())), String::new());
            row_of([
                act("Retry message", "Retry", icons::ROTATE_CCW, move || cx.app.retry(&cx.id, Some(&said.with(|said| said.id.clone())))),
                IconButton::new("Edit message", icons::PENCIL).size(Size::Sm).tip("Edit message").autofocus(back.take()).on_click(move || {
                    start.set(said.with(|said| said.text.clone()));
                    editing.set(true);
                }).el(),
            ])
        });
        let cx = me.clone();
        bar.child_if(rewinds, move || {
            let cx = cx.clone();
            act("Restore files to before this message", "Restore files to before this message", icons::UNDO2, move || if let Some(turn) = said.with(|said| said.turn.clone()) { cx.app.restore_turn(&cx.id, &turn) })
        })
    });
    let all = cx.arrive(&id, all);
    // At most 620 wide, and 84 % of the column.
    if !theirs {
        all.max_w(620.0);
    }
    let held = if theirs { col().child(all) } else { col().w(Len::Part(0.84)).align(Align::End).child(all) };
    col().align(if theirs { Align::Stretch } else { Align::End }).pad_each(0.0, 0.0, 0.0, 20.0).child(held)
}

impl Cx {
    /// A checkpoint from before this prompt exists to rewind to.
    fn restorable(&self, id: &str) -> bool {
        self.tab.items.with(|items| items.meta().restorable_user_ids.contains(id))
    }
}

/// Klein's word that threads finished, a line each; the thread opens from it when there's one.
fn reported(cx: &Cx, said: &Said) -> El {
    let chat = said.from.as_ref().and_then(|from| from.chat_id.clone());
    let text = said.text.clone();
    let content = move |ink: Signal<Color>| vec![
        col().pad_each(0.0, 5.0, 0.0, 0.0).shrink(0.0).child(klein_look::icon(icons::CORNER_DOWN_LEFT, 12.0).color(ink)),
        words(text, LINE).color(ink).min_w(0.0),
    ];
    let line = match chat {
        Some(chat) => {
            let app = cx.app;
            item_button(Kind::Inline, false, move || app.open_chat_id(&chat), |feel| {
                let ink = soft(move || if feel.hover() { foreground() } else { muted() });
                vec![row().align(Align::Start).gap(6.0).pad(6.0, 4.0).radius(size::RADIUS_SM).bg(move || if feel.hover() { tokens().hover } else { Color::CLEAR }).children(content(ink))]
            }).title("Open the thread")
        }
        None => row().align(Align::Start).gap(6.0).pad(6.0, 4.0).children(content(memo(muted))),
    };
    col().pad(-6.0, 0.0).child(line)
}

/// Who sent a message the user didn't type; the thread opens from it.
fn origin(cx: &Cx, from: &MessageOrigin, steered: bool) -> El {
    let title = from.title.clone();
    let name = match from.chat_id.clone() {
        Some(chat) => {
            let (app, said) = (cx.app, title.clone());
            item_button(Kind::Inline, false, move || app.open_chat_id(&chat), |feel| {
                let ink = soft(move || if feel.hover() { foreground() } else { tokens().secondary });
                vec![underlined(said, LINE_META, ink, 3.0, move || feel.hover()).one_line()]
            }).title(format!("Open “{title}”")).min_w(0.0).shrink(1.0)
        }
        None => words(title, Type::META).color(|| tokens().secondary).one_line().min_w(0.0).shrink(1.0),
    };
    row().align(Align::Center).gap(6.0).min_w(0.0).children([
        klein_look::icon(if steered { icons::CORNER_DOWN_RIGHT } else { icons::MESSAGES_SQUARE }, 12.0).color(muted).shrink(0.0),
        words(if steered { "Steered from" } else { "From" }, Type::META).color(muted).shrink(0.0),
        name,
    ])
}

/// What a message quotes that isn't in its text, where the text's own mentions show it.
fn above(said: &Said) -> Vec<Reference> {
    let inline: Vec<Reference> = said.references.iter().filter(|one| is_inline_reference(one)).cloned().collect();
    let there: Vec<&Reference> = mentions_in(&said.text, &inline).into_iter().map(|at| &inline[at]).collect();
    said.references.iter().filter(|one| !matches!(one, Reference::Mention(_)) && !there.contains(one)).cloned().collect()
}

fn quoted(cx: &Cx, said: &Said) -> Vec<El> {
    let all = above(said);
    if all.is_empty() {
        return vec![];
    }
    let lines = all.into_iter().map(|one| match one {
        Reference::ThreadReference(thread) => {
            let (app, chat, title) = (cx.app, thread.thread.clone(), thread.title.clone());
            item_button(Kind::Inline, false, move || app.open_chat_id(&chat), |feel| {
                let ink = soft(move || if feel.hover() || feel.key() { foreground() } else { muted() });
                vec![row().align(Align::Center).gap(8.0).min_w(0.0).children([klein_look::icon(icons::MESSAGES_SQUARE, 12.0).color(ink).shrink(0.0), words(title.clone(), LINE_META).color(ink).one_line().min_w(0.0)])]
            }).title(format!("Open “{}”", thread.title))
        }
        one => {
            let text = reference_text(&one);
            let short = text.split_whitespace().collect::<Vec<_>>().join(" ");
            let lines = col().min_w(0.0).shrink(1.0).child(words(short, Type::META).color(muted).one_line());
            if let Some(note) = reference_note(&one) {
                lines.child(words(note.to_owned(), Type::META).color(foreground).one_line().title(note.to_owned()));
            }
            row().align(Align::Start).gap(8.0).min_w(0.0).children([col().pad_each(0.0, 3.0, 0.0, 0.0).shrink(0.0).child(klein_look::icon(icons::REPLY, 12.0).color(muted)), lines]).title(text)
        }
    });
    vec![col().gap(4.0).align(Align::End).min_w(0.0).children(lines.collect::<Vec<_>>())]
}

/// Where the bytes of an attached picture are: in the folder the service keeps them in, or in the address itself.
fn attached(one: &Attachment) -> Option<Picture> {
    if one.kind != AttachmentKind::Image || one.preview_url.is_empty() {
        return None;
    }
    if one.preview_url.starts_with("data:") {
        return klein_prose::data_picture(&one.preview_url);
    }
    Some(picture(PathBuf::from(&one.path)))
}

fn attachments(cx: &Cx, all: &[Attachment]) -> El {
    let gone = signal(Vec::<String>::new());
    let many = all.iter().filter(|one| attached(one).is_some()).count();
    let (app, all) = (cx.app, all.to_vec());
    let (tiles, files) = (all.clone(), all);
    let tile = move |one: &Attachment, image: Picture| {
        let (id, name, show) = (one.id.clone(), one.name.clone(), image.clone());
        item_button(Kind::Tile, false, move || images::view(app, &name, show.clone()), |feel| {
            let drawn = hayai::image(image).semantics(|s| s.hidden = true).on_load({
                move |loaded| if loaded.is_err() { gone.update(|gone| gone.push(id.clone())) }
            });
            let boxed = col().radius(size::CARD_RADIUS).clip().bg(|| tokens().card).child(drawn);
            if many == 1 {
                // By itself it has its own shape, in the room there is.
                drawn.max_w(240.0).max_h(160.0).fit(Fit::Contain);
            } else {
                drawn.size(96.0, 96.0).fit(Fit::Cover);
            }
            let edge = move || if feel.hover() { klein_look::fade(tokens().foreground, 0.22) } else { tokens().border };
            use klein_look::surface::Surfaces;
            vec![boxed.child(col().click_through().fill().radius(size::CARD_RADIUS).border(1.0, edge)).outline(size::CARD_RADIUS, 2.0, move || feel.key())]
        }).radius(size::CARD_RADIUS).label(format!("Open {}", one.name)).title(one.name.clone())
    };
    let there = move |one: &Attachment| gone.with(|gone| !gone.contains(&one.id)).then(|| attached(one)).flatten();
    col().gap(6.0).align(Align::End).min_w(0.0).children([
        row().wrap().gap(6.0).justify(Justify::End).dynamic(move || tiles.iter().filter_map(|one| there(one).map(|image| tile(one, image))).collect()),
        col().gap(6.0).align(Align::End).dynamic(move || files.iter().filter(|one| there(one).is_none()).map(|one| file(app, one)).collect()),
    ])
}

fn file(app: klein_app::App, one: &Attachment) -> El {
    let lost = one.kind == AttachmentKind::Image;
    let chip = |ink: Signal<Color>| row().align(Align::Center).gap(8.0).pad(10.0, 8.0).min_w(220.0).max_w(320.0).radius(size::CARD_RADIUS).bg(|| tokens().well).children([
        klein_look::icon(if lost { icons::IMAGE_OFF } else { icons::FILE_TEXT }, 16.0).color(muted).shrink(0.0),
        words(one.name.clone(), Type::META).color(ink).one_line().grow().min_w(0.0),
        words(if lost { "Unavailable".to_owned() } else { item_words::format_attachment_bytes(one.size) }, Type::MICRO).color(muted).shrink(0.0),
    ]);
    if !lost && is_pdf_path(&one.name) && !one.path.is_empty() {
        // A PDF opens in the document pane, beside the chat.
        let path = one.path.clone();
        return item_button(Kind::Inline, false, move || app.open_document(&path, None, None), |_| vec![chip(memo(foreground))]).title(format!("Open {} beside the chat", one.name));
    }
    chip(memo(foreground)).title(one.name.clone())
}

/// Writes a sent message anew, in a chat that starts over from there.
fn editor(cx: &Cx, id: &str, said: Signal<Said>, editing: Signal<bool>, back: Rc<Cell<bool>>) -> El {
    let text = cx.texts.get(&format!("draft:{id}"), said.peek().text.clone());
    let sending = signal(false);
    let running = {
        let facts = cx.facts;
        memo(move || facts.with(|facts| facts.running))
    };
    let hint = move || format!("{}Original chat stays in history.", if running.get() { "Sending stops the current run. " } else { "" });
    let empty = memo(move || text.with(|text| text.trim().is_empty()));
    let cancel = Rc::new(move || {
        back.set(true);
        editing.set(false);
    });
    let (me, id) = (cx.clone(), id.to_owned());
    let send = Rc::new(move || {
        let words = text.peek().trim().to_owned();
        if words.is_empty() || sending.peek() {
            return;
        }
        sending.set(true);
        me.app.edit_message(&me.id, &id, &words).then(move |_| sending.set(false));
    });
    let field = TextField::area(text, 3).inline().typed(Type::new(size::TEXT_BODY, 22.0).body()).label("Edit message").disabled(sending).autofocus().el().describe(hint);
    let (stop, go) = (cancel.clone(), send.clone());
    field.on_key(move |key| {
        if !key.down {
            return false;
        }
        match key.key {
            Key::Escape => stop(),
            Key::Enter if !key.mods.shift => go(),
            _ => return false,
        }
        true
    });
    let has = field.focused();
    let edge = move || if has.get() { klein_look::Lab::mix(tokens().exact.foreground, 0.20, tokens().exact.shade).into() } else { tokens().border };
    col().w(Len::Part(1.0)).pad(14.0, 12.0).gap(10.0).radius(size::CARD_RADIUS).bg(|| tokens().message_surface).border(1.0, edge).children([
        field,
        row().wrap().align(Align::Center).justify(Justify::End).gap(8.0).children([
            words(hint, Type::new(11.25, 16.0).body()).color(muted).grow().min_w(0.0),
            Button::new("Cancel").disabled(sending).on_click(move || cancel()).el(),
            Button::new("Send").variant(Variant::Primary).disabled(move || sending.get() || empty.get()).on_click(move || send()).el(),
        ]),
    ])
}

/// What hovering a mention says.
fn mention_title(one: &Reference) -> String {
    match one {
        Reference::ThreadReference(thread) => format!("Open “{}”", thread.title),
        Reference::Mention(Mention::File(file)) => file.path.clone(),
        Reference::Mention(Mention::Model(model)) => model.name.clone(),
        Reference::Mention(mention) => format!("{}, in Machines", mention_label(mention)),
        _ => reference_text(one),
    }
}

/// What a mention is, as a glyph: its maker's mark, a computer, a chat, a file.
fn mention_icon(one: &Reference) -> El {
    let drawn = |icon: Icon| klein_look::icon(icon, 14.0).color(foreground);
    match one {
        Reference::Mention(Mention::Machine(_)) => drawn(icons::MONITOR),
        Reference::Mention(Mention::File(file)) => drawn(if file.directory == Some(true) { icons::FOLDER } else { icons::FILE }),
        Reference::Mention(Mention::Model(model)) => {
            let brand = match &model.model {
                Some(id) if model.agent.as_str() != "claude" => item_words::model_brand(&model.agent, Some(&format!("{id} {}", model.name))),
                _ => item_words::agent_brand(&model.agent),
            };
            marks::brand_icon(brand, 14.0).map_or_else(|| row().size(14.0, 14.0), |mark| mark.color(foreground))
        }
        _ => drawn(icons::MESSAGES_SQUARE),
    }
}

/// A sent prompt's text, with what it mentions as chips. A chat, a computer and a file open from theirs; the `@path` of a
/// PDF is a link that opens it beside the chat, picked from the menu or not.
fn mentioned(cx: &Cx, said: Signal<Said>) -> El {
    let cx = cx.clone();
    let ty = Type::new(size::TEXT_BODY, 22.0).body();
    let drawn = rich(move || said.with(|said| {
        let text = said.text.as_str();
        let local = cx.is(|facts| facts.local);
        let inline: Vec<Reference> = said.references.iter().filter(|one| is_inline_reference(one)).cloned().collect();
        let mut all: Vec<(usize, usize, Result<Reference, String>)> = find_mentions(text, &inline).into_iter().map(|found| (found.start, found.end, Ok(inline[found.reference].clone()))).collect();
        if local {
            let pdfs: Vec<_> = pdf_mentions(text).into_iter().filter(|pdf| !all.iter().any(|one| pdf.start >= one.0 && pdf.start < one.1)).collect();
            all.extend(pdfs.into_iter().map(|pdf| (pdf.start, pdf.end, Err(pdf.path))));
            all.sort_by_key(|one| one.0);
        }
        let (mut out, mut at) = (Rich::new(), 0);
        for (start, end, what) in all {
            out = out.text(&text[at..start]);
            at = end;
            let shown = &text[start..end];
            out = match what {
                Err(path) => {
                    let app = cx.app;
                    out.with(SpanStyle { underline: Some(Underline::default()), color: Some(foreground()), ..Default::default() }, |out| out.linked(move || app.open_document(&path, None, None), |out| out.with(SpanStyle { color: Some(foreground()), ..Default::default() }, |out| out.text(shown))))
                }
                Ok(Reference::PassageReference(passage)) => {
                    let quiet = klein_look::fade(foreground(), 0.74);
                    let chip = row().radius(size::RADIUS_XS).pad(1.0, 1.0).bg(|| klein_look::fade(tokens().foreground, 0.09))
                        .child(words(format!("“{}”", short_passage(&passage.text, SHORT)), ty.line(17.0)).color(quiet)).title(passage.text.clone());
                    let out = out.element_for(chip, shown, Some(14.5));
                    match &passage.note {
                        Some(note) => out.text(&format!(" {note}")),
                        None => out,
                    }
                }
                Ok(one) => out.element_for(chip(&cx, &one, shown, local, ty), shown, Some(14.5)),
            };
        }
        out.text(&text[at..])
    })).typed(ty).color(foreground);
    // Chips take the place of some words, which then can't be counted on.
    let plain = move || said.with(|said| if said.references.iter().any(is_inline_reference) { String::new() } else { said.text.clone() });
    klein_prose::found::findable(drawn, move || klein_prose::found::Set { text: plain(), base: ty.style(Color::CLEAR), spans: vec![] })
}

fn chip(cx: &Cx, one: &Reference, shown: &str, local: bool, ty: Type) -> El {
    let files = local || cx.is(|facts| facts.chat_id.is_some());
    let (app, me) = (cx.app, cx.clone());
    let open: Option<Box<dyn Fn()>> = match one {
        Reference::ThreadReference(thread) => {
            let chat = thread.thread.clone();
            Some(Box::new(move || app.open_chat_id(&chat)))
        }
        Reference::Mention(Mention::Machine(_)) => Some(Box::new(move || app.show_machines(None, None))),
        Reference::Mention(Mention::File(file)) if files => {
            let path = file.path.clone();
            Some(if local && is_pdf_path(&path) { Box::new(move || app.open_document(&path, None, None)) } else { Box::new(move || me.open_file(&path, None)) })
        }
        _ => None,
    };
    let rest: String = shown.chars().skip(1).collect();
    let content = vec![mention_icon(one).shrink(0.0), words(rest, ty.line(17.0)).color(foreground).one_line()];
    let dressed = |lit: Box<dyn Fn() -> f32>| row().align(Align::Center).gap(4.0).pad_each(5.0, 1.0, 6.0, 1.0).radius(size::RADIUS_XS).bg(move || klein_look::fade(tokens().foreground, lit())).children(content);
    let drawn = match open {
        Some(open) => item_button(Kind::Inline, false, open, |feel| vec![dressed(Box::new(move || if feel.hover() { 0.17 } else { 0.09 }))]),
        None => dressed(Box::new(|| 0.09)),
    };
    drawn.title(mention_title(one))
}

