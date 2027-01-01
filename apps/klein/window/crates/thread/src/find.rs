//! Find in chat, from the transcript's side: what there is to search, and bringing a match into view. The bar itself counts
//! and steps; the matches are marked by `klein_prose::found`.

use hayai::*;
use klein_dialogs::find::{FindBar, Shown, Transcript};
use klein_model::{find::{FindOrigin, FindPlace, find_segments, found_message}, reveal, shared::timeline_rows::{Bodies, cut_ids, whole_deep}, timeline::Timeline, shared::clip::split_middle, workgroups::derive_turns};
use klein_prose::found::{self, Found};
use std::{cell::{Cell, RefCell}, rc::Rc, time::Duration};

use crate::cx::{Cx, Untracked};

/// The room the bar takes at the top: a match isn't left under it.
const CLEAR: f32 = 56.0;

/// A long text the service keeps, by its number.
type Texts = Signal<Rc<Bodies>>;

/// Everything the chat says, with the texts that were cut, and whether all of them are there.
fn whole(cx: &Cx, texts: Texts) -> (Timeline, bool) {
    let items = cx.tab.items.get();
    texts.with(|texts| {
        let ready = items.iter().all(|item| cut_ids(item).iter().all(|id| texts.contains_key(&(*id as u64))));
        if texts.is_empty() {
            return (items.clone(), ready);
        }
        (Timeline::new(items.iter().map(|item| whole_deep(item, texts)).collect()), ready)
    })
}

/// The bar over the thread, while it is open.
pub(crate) fn bar(cx: &Cx, active: Signal<bool>, has: Signal<bool>) -> (FindBar, El) {
    let (app, tab) = (cx.app, cx.tab);
    let texts: Texts = signal(Rc::default());
    let (reader, aside) = (cx.clone(), memo(move || app.aside_room.get() > 0.0));
    let all = {
        let cx = cx.clone();
        let derived = RefCell::new(None);
        Rc::new(move || {
            let (items, _) = whole(&cx, texts);
            let next = derive_turns(derived.borrow().as_ref(), &items, tab.head.with(|tab| tab.running));
            let found = cx.base.with(|base| find_segments(&next.turns, base));
            *derived.borrow_mut() = Some(next);
            found
        })
    };
    let (first, shower, ender) = (all.clone(), cx.clone(), cx.clone());
    let bar: Rc<Cell<Option<FindBar>>> = Rc::default();
    let own = bar.clone();
    let complete = { let cx = cx.clone(); memo(move || has.get() && whole(&cx, texts).1) };
    let find = FindBar::new(app, Transcript {
        active, aside,
        segments: Box::new(move || all()),
        ready: complete,
        start: Box::new(move || {
            let Some(list) = reader.scroll.list().filter(|_| !reader.scroll.following.peek()) else { return FindOrigin::End };
            let top = list.bounds().y + CLEAR;
            let segments = untrack(|| first());
            let on_screen = segments.iter().find(|segment| reader.marked(&segment.id).is_some_and(|el| {
                let at = el.bounds();
                at.h > 0.0 && at.y + at.h > top
            }));
            on_screen.map_or(FindOrigin::End, |segment| FindOrigin::Place(FindPlace { segment: segment.id.clone(), start: 0 }))
        }),
        picked: Box::new(selected_text),
        show: Box::new(move |shown| if let Some(find) = own.get() { show(&shower, find, shown) }),
        settle: Box::new(move || {
            ender.scroll.taken_over();
            found::point_at(None, false);
        }),
        taken_over: Box::new({ let id = cx.id.clone(); move || if tab.head.with_untracked(|tab| tab.found.is_some()) { app.clear_found(&id) } }),
        closed: Box::new(move || app.focus_composer.update(|asked| *asked += 1)),
    });
    bar.set(Some(find));

    // What was cut is read while something is looked for, and let go of afterwards.
    let (me, asked) = (cx.clone(), Rc::new(RefCell::new(std::collections::HashSet::new())));
    let there = Rc::new(Cell::new(true));
    let gone = there.clone();
    on_cleanup(move || gone.set(false));
    effect(move || {
        if !find.is_open() {
            asked.borrow_mut().clear();
            return texts.set(Rc::default());
        }
        let missing: Vec<f64> = me.tab.items.with(|items| items.iter().flat_map(|item| cut_ids(item)).filter(|id| asked.borrow_mut().insert(*id as u64)).collect());
        if missing.is_empty() {
            return;
        }
        let there = there.clone();
        app.read_bodies(missing.clone()).then(move |read| {
            if !there.get() || !find.is_open() {
                return;
            }
            let mut read = read.unwrap_or_default();
            // One that is gone is noted too, or the search would wait for it for good.
            for id in missing {
                read.entry(id as u64).or_default();
            }
            texts.update(|texts| {
                let mut all = (**texts).clone();
                all.extend(read);
                *texts = Rc::new(all);
            });
        });
    });

    // Only the chat on screen marks its text.
    effect(move || if active.get() {
        found::look_for(&if find.is_open() { find.query() } else { String::new() });
    });
    // Rows that were away come back without the mark of the one on show.
    let (me, wait) = (cx.clone(), Rc::new(Cell::new(None::<Timer>)));
    effect(move || {
        let Some(list) = me.scroll.list().filter(|_| find.is_open() && active.get() && find.current().is_some()) else { return };
        _ = (list.scrolled().get(), list.content_size().get());
        let me = me.clone();
        if let Some(before) = wait.replace(Some(after(Duration::from_millis(120), move || if find.is_open() {
            if let Way::There(found) = untrack(|| locate(&me, find)) {
                found::point_at(Some(&found), false);
            }
        }))) {
            before.stop();
        }
    });

    // Opened from a search of all chats: at the message it found, once the history is there to look in.
    let (me, done) = (cx.clone(), RefCell::new(None));
    effect(move || {
        let Some(wanted) = tab.head.with(|tab| tab.found.clone()).filter(|_| active.get() && has.get()) else { return };
        if done.borrow().as_ref() == Some(&wanted) {
            return;
        }
        let row = me.tab.items.with(|items| found_message(items, &wanted).map(str::to_owned));
        if let Some(row) = row {
            untrack(|| find.open_at(&wanted.query, &row));
            *done.borrow_mut() = Some(wanted);
        }
    });
    (find, find.el())
}

enum Way {
    /// Not drawn, or not yet.
    Away,
    /// Drawn, but in the part of a long text or a line that is cut off. This fold opens it.
    Folded(String),
    There(Found),
}

/// The match on show, where it is drawn.
fn locate(cx: &Cx, find: FindBar) -> Way {
    let Some(current) = find.current() else { return Way::Away };
    let segments = find.segments();
    let Some(segment) = segments.get(current.segment) else { return Way::Away };
    // Until it opens, a request is one line of its title and one of what it would run.
    let request = segment.id.strip_suffix(":command").or(segment.id.strip_suffix(":title"));
    let short = request.and_then(|id| cx.marked(&format!("{id}:summary")).filter(|_| segment.id.ends_with(":command") && !cx.open.get(&reveal::fold(&segment.id), false).peek()));
    let Some(place) = short.or_else(|| cx.marked(&segment.id)) else { return Way::Away };
    let drawn = found::found_in(place);
    let Some(last) = drawn.len().checked_sub(1) else { return Way::Away };
    let at = if segment.exact {
        // A long output lacks its middle: those after the gap are counted from the end.
        let all = find.matches().iter().filter(|one| one.segment == current.segment).count();
        let missing = all.saturating_sub(drawn.len());
        let middle = split_middle(&segment.text, crate::work::HEAD, crate::work::TAIL).filter(|_| missing > 0 && segment.id.ends_with(":output"));
        match middle {
            Some(split) if current.start >= split.head.len() && current.start < segment.text.len() - split.tail.len() => return Way::Folded(format!("full:{}", segment.id.trim_end_matches(":output"))),
            Some(split) if current.start >= split.head.len() => current.occurrence.saturating_sub(missing),
            _ => current.occurrence,
        }.min(last)
    } else {
        current.occurrence.min(last)
    };
    let found = drawn[at].clone();
    let Some(match_at) = found.bounds() else { return Way::Away };
    let around = place.bounds();
    if let Some(id) = request.filter(|id| cx.marked(&format!("{id}:summary")).is_some() || segment.id.ends_with(":title")) {
        let fold = reveal::fold(&format!("{id}:command"));
        if match_at.x + match_at.w > around.x + around.w + 1.0 && !cx.open.get(&fold, false).peek() {
            return Way::Folded(fold);
        }
    }
    let fold = reveal::fold(&segment.id);
    // The last lines before the fold fade out: one there counts as folded away, too.
    if let Some(limit) = cx.folded_at(&segment.id) && match_at.y + match_at.h > around.y + limit - 30.0 && !cx.open.get(&fold, false).peek() {
        return Way::Folded(fold);
    }
    Way::There(found)
}

/// Opens what a match is behind, brings it into view and holds it there for a moment.
fn show(cx: &Cx, find: FindBar, shown: &Shown) {
    let segments = find.segments();
    let Some(segment) = segments.iter().find(|one| one.id == shown.place.segment) else { return };
    found::point_at(None, false);
    cx.unfold(&segment.reveal);
    let (turn, _) = cx.way_to(&reveal::RevealRequest { chain: segment.reveal.clone(), segment: segment.id.clone(), start: shown.place.start, length: 0 });
    let (me, seen) = (cx.clone(), Cell::new(false));
    cx.scroll.hold(turn, CLEAR, move || match locate(&me, find) {
        Way::Away => None,
        Way::Folded(fold) => {
            me.open.get(&fold, false).set(true);
            None
        }
        Way::There(found) => {
            if !seen.replace(true) {
                found::point_at(Some(&found), true);
            }
            found.bounds()
        }
    });
}
