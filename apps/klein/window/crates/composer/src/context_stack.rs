//! What goes with the message, over its text: files, chats and the replies it answers.

use hayai::*;
use klein_kit::*;
use klein_look::{icon, icons, *};
use klein_model::composer_context::reply_line;
use klein_model::document_links::is_pdf_path;
use klein_wire::*;
use std::path::PathBuf;

use crate::controls::META;
use crate::state::*;

fn bytes(size: f64) -> String {
    const MB: f64 = 1024.0 * 1024.0;
    if size < MB {
        format!("{} KB", (size / 1024.0).round().max(1.0))
    } else if size < 10.0 * MB {
        format!("{:.1} MB", size / MB)
    } else {
        format!("{:.0} MB", size / MB)
    }
}

/// The items shown over the text: a mention in the text speaks for itself there.
fn listed(items: &[ComposerContextItem]) -> Vec<ComposerContextItem> {
    items.iter().filter(|i| match i {
        ComposerContextItem::Attachment(_) => true,
        ComposerContextItem::MessageReference(m) => m.label.is_none(),
        ComposerContextItem::ThreadReference(t) => t.label.is_none(),
        _ => false,
    }).cloned().collect()
}

pub(crate) fn context_stack(c: Ctx) -> El {
    let shown = memo(move || c.context.with(|items| listed(items)));
    col().child_if(move || shown.with(|s| !s.is_empty()), move || {
        let files = move || shown.get().into_iter().filter(|i| matches!(i, ComposerContextItem::Attachment(_))).collect::<Vec<_>>();
        let rest = move || {
            let all = shown.get();
            let (mut threads, replies): (Vec<_>, Vec<_>) = all.into_iter().filter(|i| !matches!(i, ComposerContextItem::Attachment(_))).partition(|i| matches!(i, ComposerContextItem::ThreadReference(_)));
            threads.extend(replies);
            threads
        };
        let id = |i: &ComposerContextItem| i.id().cloned().unwrap_or_default();
        let (some, more) = (memo(move || !files().is_empty()), memo(move || !rest().is_empty()));
        let inside = col().gap(6.0)
            .child_if(some, move || row().wrap().gap(8.0).pad(0.0, 2.0).each(files, id, move |item| match item.peek() {
                ComposerContextItem::Attachment(a) => file(c, a.attachment),
                _ => row(),
            }))
            .child_if(more, move || row().wrap().gap(4.0).align(Align::Start).each(rest, id, move |item| match item.peek() {
                ComposerContextItem::ThreadReference(t) => thread(c, t),
                ComposerContextItem::MessageReference(m) => reply(c, m),
                _ => row(),
            }));
        let s = scroller(inside, Bar::LIST);
        col().pad_each(12.0, 12.0, 12.0, 0.0).child(s.el.max_h(148.0).min_h(0.0))
    })
}

fn take_away(c: Ctx, name: String, id: String, tip: &'static str) -> El {
    IconButton::painted(name, |ink| icon(icons::X, 12.0).color(ink)).size(Size::Xs).tip(tip).disabled(c.submitting).on_click(move || c.remove_item(&id)).el()
}

fn thread(c: Ctx, t: ThreadReferenceContextItem) -> El {
    row().align(Align::Center).gap(8.0).h(28.0).pad_each(12.0, 0.0, 4.0, 0.0).radius(size::RADIUS_MD).bg(|| tokens().selected).max_w(320.0)
        .title(format!("The agent gets this chat's latest messages: {}", t.title))
        .child(icon(icons::MESSAGES_SQUARE, 14.0).color(|| tokens().muted).shrink(0.0))
        .child(words(t.title.clone(), META).color(|| tokens().foreground).one_line().ellipsis(Ellipsis::End).min_w(0.0))
        .child(take_away(c, format!("Remove {}", t.title), t.id, "Remove"))
}

/// A whole reply the prompt answers: its first line, which opens to all of it.
fn reply(c: Ctx, m: MessageReferenceContextItem) -> El {
    let open = signal(false);
    let (line, whole) = (reply_line(&m.text), m.text.clone());
    let note = m.note.clone();
    let button = item_button(Kind::Trigger, false, move || open.update(|o| *o = !*o), move |feel| {
        let ink = move || if feel.hover() { tokens().foreground } else { tokens().secondary };
        let text = words(move || if open.get() { whole.clone() } else { line.clone() }, META).color(ink).min_w(0.0);
        effect(move || if open.get() {
            text.max_lines(0);
        } else {
            text.max_lines(1).ellipsis(Ellipsis::End);
        });
        let text = col().min_w(0.0).shrink(1.0).child(text);
        vec![icon(icons::REPLY, 14.0).color(|| tokens().muted).shrink(0.0), text, row().min_w(0.0).shrink(0.0).max_w(180.0).children(note.map(|n| words(n, META).color(|| tokens().foreground).one_line().ellipsis(Ellipsis::End)))]
    });
    row().align(Align::Start).grow().w(Len::Part(1.0)).min_w(0.0).radius(size::RADIUS_MD).bg(|| tokens().selected).pad_each(0.0, 0.0, 4.0, 0.0)
        .child(button.pad(10.0, 5.0).min_w(0.0).shrink(1.0).bg(Color::CLEAR).expanded(open).title(move || if open.get() { "Show less" } else { "Show the whole message" }.to_owned()))
        .child(col().pad(0.0, 3.0).child(take_away(c, "Stop replying".into(), m.id, "Stop replying")))
}

fn file(c: Ctx, a: Attachment) -> El {
    let id = a.id.clone();
    let id = move || c.context.with_peek(|all| all.iter().find(|i| matches!(i, ComposerContextItem::Attachment(x) if x.attachment.id == id)).and_then(|i| i.id().cloned()).unwrap_or_default());
    let dismiss = move |name: &str, over: Signal<bool>| {
        let says = format!("Remove {name}");
        let id = id.clone();
        let e = IconButton::painted(says.clone(), |ink| icon(icons::X, 12.0).color(ink)).size(Size::Xs).over_image().tip(says).disabled(c.submitting).on_click(move || c.remove_item(&id())).el();
        let near = e.focused_by_key();
        col().pin(None, Some(4.0), Some(4.0), None).opacity(move || if over.get() || near.get() { 1.0 } else { 0.0 }).child(e)
    };
    if a.kind == AttachmentKind::Image && !a.preview_url.is_empty() {
        let shot = picture(PathBuf::from(&a.path));
        let (p, name) = (shot.clone(), a.name.clone());
        // A preview whose file is gone shows as a file card, not a broken image.
        let missing = memo(move || p.error().is_some());
        let a2 = a.clone();
        return row().swap(missing, move |missing| {
            if missing {
                return card(c, &a2, true, dismiss.clone());
            }
            let warns = memo(move || c.image_warning().map(|w| w.0));
            let e = col().size(56.0, 56.0).radius(size::RADIUS_MD);
            let over = e.hovered();
            let name2 = name.clone();
            e.child(image(shot.clone()).fit(Fit::Cover).size(56.0, 56.0).radius(size::RADIUS_MD).label(name.clone()))
                .child(col().pin(Some(0.0), Some(0.0), Some(0.0), Some(0.0)).radius(size::RADIUS_MD).click_through().border(1.0, move || if warns.with(Option::is_some) { tokens().amber } else { tokens().image_edge }))
                .child_if(move || warns.with(Option::is_some), || {
                    row().center().size(18.0, 18.0).radius(9.0).bg(rgb(0x000000).a(0.58)).pin(Some(4.0), None, None, Some(4.0)).child(icon(icons::EYE_OFF, 12.0).color(rgb(0xeaa63c)))
                })
                .child(dismiss(&name, over))
                .title(move || match warns.get() {
                    Some(w) => format!("{name2}\n{w}"),
                    None => name2.clone(),
                })
        });
    }
    card(c, &a, a.kind == AttachmentKind::Image, dismiss)
}

fn card(c: Ctx, a: &Attachment, gone: bool, dismiss: impl Fn(&str, Signal<bool>) -> El) -> El {
    let (name, size) = (a.name.clone(), if gone { "Unavailable".to_owned() } else { bytes(a.size) });
    let content = move || vec![
        row().center().size(20.0, 20.0).shrink(0.0).child(icon(if gone { icons::IMAGE_OFF } else { icons::FILE_TEXT }, 16.0).color(|| tokens().muted)),
        col().min_w(0.0)
            .child(words(name.clone(), META).color(|| tokens().foreground).one_line().ellipsis(Ellipsis::Middle))
            .child(words(size.clone(), Type::new(size::TEXT_MICRO, 16.0)).color(|| tokens().muted).one_line()),
    ];
    let e = row().align(Align::Center).h(56.0).max_w(240.0).radius(size::RADIUS_MD).bg(|| tokens().well);
    let over = e.hovered();
    if is_pdf_path(&a.name) && !a.path.is_empty() && !gone {
        // A PDF opens in the document pane, to read it while writing about it.
        let path = a.path.clone();
        let open = item_button(Kind::Trigger, false, move || c.app.open_document(&path, None, None), move |_| content());
        e.child(open.h(56.0).gap(8.0).pad_each(12.0, 0.0, 28.0, 0.0).min_w(0.0).radius(size::RADIUS_MD).title(format!("Open {} beside the chat", a.name)))
    } else {
        e.child(row().align(Align::Center).gap(8.0).pad_each(12.0, 0.0, 28.0, 0.0).min_w(0.0).children(content())).title(a.name.clone())
    }
    .child(dismiss(&a.name, over))
}
