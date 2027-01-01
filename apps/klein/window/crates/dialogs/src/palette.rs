//! Search: chats, the messages in them, projects and commands.

use crate::common::{follow, here};
use hayai::*;
use klein_app::{App, PaletteAction};
use klein_kit::{Attention, Bar, Close, Dialog, Sheet, TextField, Tip, attention_badge, facts, said, scroller};
use klein_look::{Type, icons, icons::search_icon, size, tokens, words};
use klein_model::{attention, palette_rank::{PaletteSection, rank_palette}};
use std::{cell::{Cell, RefCell}, collections::HashSet, rc::Rc, time::Duration};

/// What it opens on, before anything is typed.
const START: [&str; 4] = ["Needs you", "Open chats", "Recent chats", "Recently closed"];
/// Enough chats to fill the opening list by themselves.
const START_ROWS: usize = 6;
/// Rows PageUp and PageDown move by.
const PAGE: i64 = 8;
/// Shorter words are in every chat.
const LEAST: usize = 3;

pub fn watch(app: App) {
    follow(app, move || app.palette_open.get().then_some(()), move || app.close_palette(), move |(), done| {
        Dialog::new("Search").sheet(Sheet::Palette).on_close(move || done()).open(move |close| palette(app, close))
    });
}

type Sections = Rc<Vec<PaletteSection<PaletteAction>>>;
/// What a search of the messages found, and for which words.
type Found = Rc<(String, Vec<PaletteAction>)>;

fn starts(group: &str) -> bool {
    START.contains(&group)
}

/// What to list, and whether the messages are still being searched.
fn listed(actions: Vec<PaletteAction>, query: &str, found: &Found) -> (Vec<PaletteSection<PaletteAction>>, bool) {
    let needle = query.trim();
    let searching = needle.encode_utf16().count() >= LEAST && found.0 != needle;
    // It opens on chats. Commands join as soon as something is typed. With only a few chats there is room for both.
    let all = if needle.is_empty() {
        let (mut chats, rest): (Vec<_>, Vec<_>) = actions.into_iter().partition(|a| starts(a.group));
        if chats.len() < START_ROWS {
            chats.extend(rest);
        }
        chats
    } else {
        actions
    };
    let mut titled = rank_palette(all, query);
    let shown: HashSet<Option<String>> = titled.iter().flat_map(|s| &s.items).map(|a| a.chat_id.clone()).collect();
    // While the next answer is on its way, a query that only grew keeps the hits it had, so they don't flicker.
    let stale = searching && !found.0.is_empty() && needle.starts_with(&found.0);
    if found.0 == needle || stale {
        // They come ranked by time and matched already, so they follow the titles as they are.
        titled.extend(rank_palette(found.1.iter().filter(|a| !shown.contains(&a.chat_id)).cloned().collect(), ""));
    }
    (titled, searching)
}

fn palette(app: App, close: Close) -> El {
    let (query, cursor) = (signal(String::new()), signal(0usize));
    let found: Signal<Found> = signal(Rc::new(Default::default()));
    let (sections, searching): (Signal<Sections>, _) = (signal(Rc::new(vec![])), signal(false));
    effect(move || {
        let (all, busy) = listed(app.palette_actions(), &query.get(), &found.get());
        sections.set(Rc::new(all));
        searching.set(busy);
    });
    let count = memo(move || sections.with(|s| s.iter().map(|s| s.items.len()).sum::<usize>()));

    // The messages are with the service: asked once typing pauses, and only the last answer counts.
    let waits = Rc::new(Cell::new(None::<Timer>));
    let (w, there) = (waits.clone(), here());
    effect(move || {
        let needle = query.with(|q| q.trim().to_string());
        if let Some(t) = w.take() {
            t.stop();
        }
        if needle.encode_utf16().count() < LEAST {
            return;
        }
        let there = there.clone();
        w.set(Some(after(Duration::from_millis(150), move || {
            let asked = needle.clone();
            app.search_chat_text(&needle).then(move |hits| {
                if there() && query.with(|q| q.trim() == asked) {
                    // A failed search settles as no hits, so that it doesn't say "Searching chats…" for good.
                    found.set(Rc::new((asked, hits.unwrap_or_default())));
                }
            });
        })));
    });
    on_cleanup(move || if let Some(t) = waits.take() { t.stop() });

    // The list goes along with the cursor only when the user moved it, not when it is made anew underneath.
    let follow = signal(true);
    effect(move || {
        query.with(|_| ());
        follow.set(true);
        cursor.set(0);
    });
    effect(move || {
        let last = count.get().saturating_sub(1);
        if cursor.peek() > last {
            cursor.set(last);
        }
    });

    let run = Rc::new(move |a: PaletteAction| {
        close.now();
        a.run(app);
    });
    let pick = run.clone();
    let to = move |at: i64| {
        follow.set(true);
        cursor.set(at.clamp(0, (count.peek() as i64 - 1).max(0)) as usize);
    };
    let input = TextField::new(query).inline().typed(Type::new(size::TEXT_TITLE, 20.0)).label("Search chats, projects and commands").hint("Search chats, projects and commands\u{2026}").autofocus().el().grow();
    // The stylesheet says nothing of this hint, so it has Chromium's grey in every theme.
    effect(move || {
        tokens();
        input.hint_color(rgb(0x757575));
    });
    input.role(Role::ComboBox).expanded(true).on_key(move |k| {
        if !k.down {
            return false;
        }
        let now = cursor.peek() as i64;
        // Home and End move in the words once there are some; with Ctrl they always jump.
        let jump = k.mods.ctrl || k.mods.meta || query.with(String::is_empty);
        match k.key {
            Key::Down => to(now + 1),
            Key::Up => to(now - 1),
            Key::PageDown => to(now + PAGE),
            Key::PageUp => to(now - PAGE),
            Key::Home if jump => to(0),
            Key::End if jump => to(i64::MAX),
            Key::Enter => {
                let at = cursor.peek();
                if let Some(a) = untrack(|| sections.with(|s| s.iter().flat_map(|s| &s.items).nth(at).cloned())) {
                    pick(a);
                }
            }
            _ => return false,
        }
        true
    });
    let head = row().align(Align::Center).gap(12.0).h(51.0).pad(20.0, 0.0).shrink(0.0).children([klein_look::icon(icons::SEARCH, 16.0).color(|| tokens().muted).shrink(0.0), input]);

    let say = move || match count.get() {
        _ if searching.get() => "Searching chats\u{2026}".to_string(),
        0 => "Nothing matches.".into(),
        1 => "1 result".into(),
        n => format!("{n} results"),
    };
    let status = col().shrink(0.0).swap(memo(move || count.get() == 0), move |none: bool| {
        if !none {
            return said(say);
        }
        col().pad(24.0, 32.0).role(Role::Status).live(Say::Polite).child(words(say, Type::UI).color(|| tokens().muted).text_align(0.5))
    });

    let pointer = signal(None::<(f32, f32)>);
    let list = col().pad_each(10.0, 6.0, 10.0, 10.0).role(Role::List).label("Search results");
    let shown = Rc::new(RefCell::new(Vec::new()));
    let rows = shown.clone();
    list.on_event(move |e| {
        if let Event::Move(p) = e {
            pointer.set(Some((p.wx, p.wy)));
        }
        false
    });
    list.dynamic(move || {
        let all = sections.get();
        let typed = untrack(|| query.with(|q| !q.trim().is_empty()));
        let mut at = 0;
        rows.borrow_mut().clear();
        let mut out: Vec<El> = all.iter().map(|s| {
            let heading = col().pad_each(10.0, 12.0, 10.0, 4.0).semantics(|s| s.hidden = true).child(words(s.group.clone(), Type::new(size::TEXT_META, 20.0).body()).color(|| tokens().muted));
            let group = col().role(Role::Group).label(s.group.clone()).child(heading);
            for a in &s.items {
                let (mine, run, act) = (at, run.clone(), a.clone());
                at += 1;
                let on = memo(move || cursor.get() == mine);
                let e = result(a, on).on_click(move || run(act.clone())).on_event(move |e| {
                    // Rows that scroll under a resting pointer hear of it too, and must not take the keyboard's place.
                    if let Event::Move(p) = e && pointer.peek().is_some_and(|m| m != (p.wx, p.wy)) {
                        follow.set(false);
                        cursor.set(mine);
                    }
                    false
                });
                rows.borrow_mut().push(e);
                group.child(e);
            }
            if s.more > 0 {
                group.child(more(format!("{} more \u{2014} {}", s.more, if typed { "keep typing to narrow" } else { "type to search" })));
            }
            group
        }).collect();
        if !typed && at > 0 && all.iter().all(|s| starts(&s.group)) {
            out.push(more("Type to find commands, settings and older chats".into()));
        }
        out
    });
    let s = scroller(list, Bar::PAGE);
    let window = window_size(this_window());
    effect(move || _ = s.el.max_h((window.get().1 * 0.56).min(520.0)));
    // Only now are the rows there that it can go to.
    effect(move || {
        let at = cursor.get();
        query.with(|_| ());
        if follow.peek() {
            let rows = shown.clone();
            after(Duration::ZERO, move || if let Some(e) = rows.borrow().get(at) { _ = e.reveal() });
        }
    });
    col().children([head, col().h(1.0).shrink(0.0).bg(|| tokens().hairline), status, s.el.shrink(1.0).min_h(0.0)])
}

fn more(s: String) -> El {
    col().pad(10.0, 6.0).child(words(s, Type::new(size::TEXT_META, 20.0).body()).color(|| tokens().muted))
}

fn result(a: &PaletteAction, on: Signal<bool>) -> El {
    let e = row().align(Align::Center).min_h(32.0).pad(10.0, 6.0).radius(size::MENU_ROW_RADIUS).cursor(Cursor::Hand).role(Role::ListItem).selected(on)
        // Out of the order of Tab: the arrows go through the rows, and typing stays in the field.
        .keep_focus().skip_tab().focus_ring(false).bg(move || if on.get() { tokens().row_highlight } else { Color::CLEAR });
    e.child(row().w(26.0).shrink(0.0).child(search_icon(a.group, &a.label).el(16.0).color(|| tokens().muted)));
    e.child(words(a.label.clone(), Type::new(size::TEXT_UI, 20.0)).color(move || if on.get() { tokens().foreground } else { tokens().secondary }).one_line().grow().min_w(0.0).title(a.label.clone()));
    if a.pinned {
        e.child(klein_look::icon(icons::PIN, 12.0).color(|| tokens().muted).shrink(0.0).role(Role::Image).label("Pinned").title("Pinned"));
    }
    if let Some(b) = a.badge {
        e.child(attention_badge(badge(b)));
    }
    if !a.hint.is_empty() {
        e.child(row().pad_each(16.0, 0.0, 0.0, 0.0).shrink(0.0).max_w(Len::Part(0.45)).clip().child(facts(a.hint.clone(), Type::new(size::TEXT_META, 20.0), || tokens().muted)).title(a.hint.clone()));
    }
    e
}

fn badge(a: attention::Attention) -> Attention {
    match a {
        attention::Attention::Approval => Attention::Approval,
        attention::Attention::Question => Attention::Question,
        attention::Attention::Done => Attention::Done,
        attention::Attention::Failed => Attention::Failed,
        attention::Attention::Stopped => Attention::Stopped,
    }
}
