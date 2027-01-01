//! The find row: every hit in the document, stepped through with Enter.

use std::cell::{Cell, RefCell};
use std::rc::Rc;
use std::time::Duration;

use hayai::*;
use klein_kit::{IconButton, TextField};
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_model::document_links::{MATCH_LIMIT, PageText, find_in_pages};

use super::view::View;
use super::{PANEL_X, tool};

pub(super) fn find_row(view: &Rc<View>) -> El {
    let (query, searching) = (signal(String::new()), signal(false));
    let pages: Rc<RefCell<Option<Vec<Option<PageText>>>>> = Rc::default();
    let (turn, timer) = (Rc::new(Cell::new(0u64)), Cell::new(None::<Timer>));
    let (own, now) = (view.clone(), turn.clone());
    effect(move || {
        let (asked, doc) = (query.get(), own.doc.get());
        if let Some(old) = timer.take() {
            old.stop();
        }
        let at = now.get() + 1;
        now.set(at);
        if asked.trim().is_empty() {
            untrack(|| {
                own.matches.set(None);
                searching.set(false);
            });
            return;
        }
        let (own, now, pages, count) = (own.clone(), now.clone(), pages.clone(), doc.sizes.len());
        timer.set(Some(after(Duration::from_millis(120), move || {
            let search = {
                let (own, pages) = (own.clone(), pages.clone());
                move || {
                    if now.get() != at {
                        return;
                    }
                    searching.set(false);
                    let found = find_in_pages(pages.borrow().as_deref().unwrap_or_default(), &asked, MATCH_LIMIT);
                    own.active.set(0);
                    let first = found.first().copied();
                    own.matches.set(Some(Rc::new(found)));
                    if let Some(first) = first {
                        own.show_page(first.page);
                    }
                }
            };
            if pages.borrow().as_ref().is_some_and(|all| all.len() == count) {
                return search();
            }
            // Every page's text, read once, the first time something is searched for.
            searching.set(true);
            let (left, search) = (Rc::new(Cell::new(count)), Rc::new(RefCell::new(Some(search))));
            let texts = own.texts.peek();
            for page in 1..=count {
                let (left, search, texts2, pages) = (left.clone(), search.clone(), texts.clone(), pages.clone());
                texts.want(page, move || {
                    left.set(left.get() - 1);
                    if left.get() == 0 {
                        *pages.borrow_mut() = Some((1..=count).map(|page| texts2.now(page).map(|words| words.page_text())).collect());
                        if let Some(search) = search.take() {
                            search();
                        }
                    }
                });
            }
        })));
    });
    let (matches, active, open) = (view.matches, view.active, view.find_open);
    on_cleanup(move || {
        turn.set(turn.get() + 1);
        matches.set(None);
    });

    // The current hit, once its page is drawn, is scrolled to.
    let (own, shown) = (view.clone(), Cell::new(None));
    effect(move || {
        let (texts, hits, at) = (own.texts.get(), matches.get(), active.get());
        let Some(hit) = hits.as_ref().and_then(|hits| hits.get(at).copied()) else { return shown.set(None) };
        let key = (Rc::as_ptr(hits.as_ref().unwrap()) as usize, at);
        if texts.get(hit.page).is_none() || shown.replace(Some(key)) == Some(key) {
            return;
        }
        if let Some(first) = texts.boxes_of(&hit).first() {
            untrack(|| own.show_part(hit.page, *first));
        }
    });

    let own = view.clone();
    let step = move |back: bool| {
        let Some(hits) = matches.peek().filter(|hits| !hits.is_empty()) else { return };
        let count = hits.len();
        let next = (active.peek() + if back { count - 1 } else { 1 }) % count;
        active.set(next);
        own.show_page(hits[next].page);
    };
    let field = TextField::new(query).inline().label("Find in document").hint("Find in document").autofocus().el().grow().min_w(0.0);
    let (own, go) = (view.clone(), step.clone());
    field.on_key(move |key| {
        match key.key {
            _ if !key.down => return false,
            Key::Enter if !key.mods.command() => go(key.mods.shift),
            Key::Escape => {
                open.set(false);
                own.scroller.focus();
            }
            _ => return false,
        }
        true
    });
    let (nudge, seen) = (view.app.document_find_nudge, Cell::new(view.app.document_find_nudge.peek()));
    effect(move || {
        let now = nudge.get();
        if seen.replace(now) != now {
            untrack(|| _ = field.focus().editing().select(0..query.peek().len()));
        }
    });

    let count = move || match matches.get() {
        _ if searching.get() => "Searching\u{2026}".to_owned(),
        None => String::new(),
        Some(hits) if hits.is_empty() => "No matches".to_owned(),
        Some(hits) => format!("{} of {}", active.get() + 1, hits.len()),
    };
    let count = words(count, Type::new(size::TEXT_META, 20.0).body().tabular()).color(|| tokens().muted).one_line().live(Say::Polite);
    let none = move || matches.with(|hits| hits.as_ref().is_none_or(|hits| hits.is_empty()));
    let part = |button: IconButton| view.within.part(button.el());
    let forth = step.clone();
    let line = col().h(1.0).pin(Some(0.0), None, Some(0.0), Some(0.0)).bg(|| tokens().hairline);
    row().align(Align::Center).gap(4.0).h(40.0).pad_each(PANEL_X, 0.0, 14.0, 1.0).semantics(|s| s.role = Role::Group).label("Find in document").children([
        col().shrink(0.0).pad_each(0.0, 0.0, 4.0, 0.0).child(icon(icons::SEARCH, 14.0).color(|| tokens().muted)),
        view.within.part(field),
        col().shrink(0.0).pad(4.0, 0.0).child(count),
        part(tool("Previous match", icons::CHEVRON_UP).disabled(none).tip("Previous  Shift+Enter").on_click(move || step(true))),
        part(tool("Next match", icons::CHEVRON_DOWN).disabled(none).tip("Next  Enter").on_click(move || forth(false))),
        part(tool("Close find", icons::X).tip("Close  Esc").on_click(move || open.set(false))),
        line,
    ])
}
