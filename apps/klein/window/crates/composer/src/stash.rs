//! Messages set aside: a tab at the right over the composer while there are some, and the list it opens.

use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::motion::{Appear, BASE, FAST, Moves, SLOW, eased, EASE_CSS};
use klein_look::surface::menu_surface;
use klein_look::{icon, icons, *};
use klein_model::state::format_age;
use klein_model::time::now;
use klein_wire::*;

use crate::controls::{Presses, keys};
use crate::state::*;

const UI: Type = Type::new(size::TEXT_UI, 20.0).body();
const META: Type = Type::new(size::TEXT_META, 18.0);

fn preview(m: &SavedDraftStash) -> String {
    let text = if !m.text.trim().is_empty() { m.text.trim().to_owned() } else {
        App::stashed_context(m).iter().map(|i| match i {
            ComposerContextItem::Attachment(a) => a.attachment.name.clone(),
            ComposerContextItem::ThreadReference(t) => format!("@{}", t.title),
            ComposerContextItem::Mention(m) => format!("@{}", crate::field::label_of(&Reference::Mention(m.reference.clone()))),
            ComposerContextItem::MessageReference(r) => r.text.clone(),
            _ => String::new(),
        }).collect::<Vec<_>>().join(" \u{b7} ")
    };
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let cut = klein_model::js::head(&line, 200);
    if cut.len() == line.len() { line } else { format!("{}\u{2026}", cut.trim_end()) }
}

/// `tabbed`: there is a tab under it, which it steps in from and is a shade stronger than.
pub(crate) fn badge(c: Ctx, tabbed: Signal<bool>) -> El {
    let some = memo(move || c.stash.with(|s| !s.is_empty()));
    let open = memo(move || c.stash_at.get().is_some());
    let slot = row().justify(Justify::End).pad(16.0, 0.0);
    effect(move || _ = slot.pad(if tabbed.get() { 32.0 } else { 16.0 }, 0.0));
    let presses = Presses::new();
    let now_open: Signal<Option<Overlay>> = signal(None);
    on_cleanup(move || if let Some(o) = now_open.peek() { o.close() });
    effect(move || {
        let want = open.get();
        untrack(|| {
            if let Some(o) = now_open.peek() {
                now_open.set(None);
                o.close();
            }
            if want {
                now_open.set(Some(drawer(c, slot, presses)));
            }
        });
    });
    slot.child_if(some, move || {
        let off = memo(move || c.stash_disabled());
        let fill = move || {
            let under = crate::tab_ground(c.app);
            if !tabbed.get() || crate::over_picture(c.app) { return under }
            let x = tokens().exact;
            // The same words as the tab's ground with 3 % of the text over it.
            if tokens().dark { x.foreground.mix(0.05, x.shade).fade(0.903).into() } else { x.foreground.mix(0.064, x.background).into() }
        };
        let count = move || c.stash.with(Vec::len);
        let e = item_button(Kind::Trigger, off, move || if !presses.spent() { c.stash_at.set(if c.stash_at.peek().is_some() { None } else { Some(0) }) }, move |feel| {
            let ink = move || if feel.hover() || open.get() { tokens().foreground } else { tokens().muted };
            let newest = memo(move || c.stash.with(|s| s.first().map(|m| m.id.clone())));
            vec![
                icon(icons::BOOKMARK, 14.0).color(ink),
                row().swap(newest, move |_: Option<String>| {
                    let w = words("Stash", META).color(ink);
                    if reduced_motion() { return w }
                    let came = signal(false);
                    after(std::time::Duration::ZERO, move || came.set(true));
                    let t = eased(move || if came.get() { 1.0 } else { 0.0 }, SLOW, EASE_CSS);
                    w.opacity(t).offset(move || (0.0, 2.0 * (1.0 - t.get())))
                }),
            ]
        }).h(28.0).gap(6.0).pad(12.0, 0.0).radius_each(size::TAB_ROW_RADIUS, size::TAB_ROW_RADIUS, 0.0, 0.0).bg(fill).keep_focus().expanded(open)
            .label(move || format!("Stashed messages, {}", count()))
            .title(move || if count() == 1 { "1 stashed message".into() } else { format!("{} stashed messages", count()) })
            .appear(Appear::In, BASE);
        presses.watch(e, move || open.get());
        e
    })
}

fn drawer(c: Ctx, anchor: El, presses: Presses) -> Overlay {
    let place = move |r: Room| {
        let (a, (w, h)) = (r.anchor, r.size);
        // The badge, when there is one, is at the right end of its line.
        let right = a.x + a.w - 16.0;
        let high = if a.h > 0.0 { a.y } else { a.y };
        let (above, below) = (high - 18.0, r.window.1 - a.y - a.h - 18.0);
        let up = above >= h || above >= below;
        ((right - w).clamp(12.0, (r.window.0 - 12.0 - w).max(12.0)), if up { high - 6.0 - h } else { a.y + a.h + 6.0 })
    };
    Popover::new(At::El(anchor), place).no_focus().on_close(move || {
        presses.gone();
        c.stash_at.set(None);
    }).open(move |window| {
        // It goes as it was: what is restored leaves the list once the list is gone.
        let listed = signal(c.stash.peek());
        effect(move || {
            let all = c.stash.get();
            if c.stash_at.with(Option::is_some) {
                listed.set(all);
            }
        });
        let content = col().pad_each(0.0, 0.0, 6.0, 0.0)
            .child_if(move || listed.with(Vec::is_empty), || words(format!("Press {} to stash a draft", keys("CmdOrCtrl+S")), UI).color(|| tokens().muted).pad(8.0, 6.0))
            .each(listed, |m| m.id.clone(), move |m| {
                let message = m.peek();
                let id = message.id.clone();
                let at = memo(move || listed.with(|s| s.iter().position(|x| x.id == id)));
                let on = memo(move || at.get().is_some() && c.stash_at.get() == at.get());
                let off = memo(move || c.stash_disabled());
                let snippet = preview(&message);
                let (images, others): (Vec<_>, Vec<_>) = files(&App::stashed_context(&message)).into_iter().partition(|f| f.kind == AttachmentKind::Image);
                let (restored, gone, created) = (message.clone(), message.id.clone(), message.created_at);
                let e = row().radius(size::MENU_ROW_RADIUS).shrink(0.0).role(Role::ListItem).selected(on);
                let over = e.hovered();
                let drop = IconButton::new(format!("Delete stashed message {snippet}"), icons::X).danger().size(Size::Sm).disabled(off).on_click(move || c.delete_stashed(&gone)).el();
                let (key, seen) = (drop.is_focused(), memo(move || over.get()));
                _ = key;
                let held = drop.focused();
                let back = item_button(Kind::Row, off, move || c.restore_stashed(restored.clone()), |_| vec![
                    words(snippet.clone(), UI).color(|| tokens().foreground).one_line().ellipsis(Ellipsis::End).grow().min_w(0.0),
                    row().shrink(0.0).children(images.iter().take(3).enumerate().map(|(i, f)| col().size(if i == 0 { 16.0 } else { 0.0 }, 16.0).child(
                        image(picture(std::path::PathBuf::from(&f.path))).fit(Fit::Cover).size(16.0, 16.0).radius(4.0).border(1.0, || tokens().border)))),
                    row().shrink(0.0).align(Align::Center).gap(4.0).children((!others.is_empty()).then(|| icon(icons::FILE, 12.0).color(|| tokens().muted)))
                        .children((!others.is_empty()).then(|| words(others.len().to_string(), META).color(|| tokens().muted))),
                    words(format_age(now() - created), META.tabular()).color(|| tokens().muted).min_w(22.0).text_align(1.0).shrink(0.0).opacity(move || if seen.get() || held.get() { 0.0 } else { 1.0 }),
                ]);
                back.min_h(32.0).pad(10.0, 6.0).gap(10.0).grow().min_w(0.0).radius(size::MENU_ROW_RADIUS).bg(|| Color::CLEAR).label(format!("Restore stashed message {snippet}"));
                let here = move || if at.peek() != c.stash_at.peek() && let Some(at) = at.peek() { c.stash_at.set(Some(at)) };
                let focus = back.focused();
                effect(move || if focus.get() || held.get() { untrack(here) });
                effect(move || if on.get() { _ = e.reveal() });
                let moved = std::cell::Cell::new(None);
                e.bg(move || if on.get() { tokens().selected } else { Color::CLEAR })
                    .child(back)
                    .child(row().pin(None, Some(0.0), Some(4.0), Some(0.0)).align(Align::Center).child(drop.opacity(move || if seen.get() || held.get() { 1.0 } else { 0.0 })))
                    .on_event(move |ev| {
                        if let Event::Move(p) = ev && moved.replace(Some((p.wx, p.wy))).is_some_and(|was| was != (p.wx, p.wy)) {
                            here();
                        }
                        false
                    })
            });
        let s = scroller(content, Bar::PAGE);
        s.el.role(Role::List).label("Stashed messages").shrink(1.0).min_h(0.0);
        let panel = menu_surface().w(400.0).pad_each(6.0, 6.0, 0.0, 6.0).keep_focus().child(s.el).appear_sharp(Appear::Pop, FAST);
        effect(move || _ = s.el.max_h((window.get().1 * 0.4).min(384.0)));
        panel
    })
}
