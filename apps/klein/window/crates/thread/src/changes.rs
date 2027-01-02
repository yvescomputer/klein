//! A turn's result under its reply: which files it touched, each with its diff, how the last test run on them went, the
//! turn's undo and a door into the full review.

use hayai::*;
use klein_kit::{Button, Feel, Kind, Size, Variant, item_button, spinner, underlined};
use klein_look::{Type, icons, motion::{BASE, EASE, eased}, size, surface::Surfaces, tokens, words};
use klein_model::{reveal::{self, RevealRequest}, shared::timeline_rows::whole as made_whole, turn_result::{TestRun, Tone, test_fact, wants_tests}, workgroups::pluralize};
use klein_prose::{ChangedFile, FileRow, FileStatus, diff_stat, file_diff, patch_has_positions};
use klein_model::panel_surfaces::SingletonKind;
use klein_wire::{FileDiffStatus, TimelineItemChangesSource};
use std::{rc::Rc, sync::Arc};

use crate::{bits::*, cx::{Cx, It}};

/// At most this many files are listed.
const MOST: usize = klein_prose::MAX_ROWS;

/// What is known of a turn's tests.
#[derive(Clone, PartialEq, Default)]
pub(crate) enum Tested {
    #[default]
    Unknown,
    /// Known to have run none.
    Never,
    Ran(TestRun),
}

#[derive(Clone, PartialEq)]
struct Fact {
    text: String,
    tone: Tone,
    why: &'static str,
    at: Option<(Vec<String>, String)>,
}

pub(crate) fn card(cx: &Cx, row: Signal<It>, tests: Signal<Tested>) -> El {
    let id = row.peek().id().to_owned();
    let open = cx.open.get(&reveal::changes(&id), false);
    let near = signal(false);
    let (app, facts) = (cx.app, cx.facts);
    // The card with its patches once they are here, and whether it waits for them.
    let item = memo(move || {
        let item = row.get();
        let cut = item.changes().and_then(|card| card.cut.clone());
        let whole = cut.is_none();
        match cut.filter(|_| open.get() || near.get()) {
            None => (item, whole),
            Some(id) => match app.body(id.id) {
                Some(body) => (It(Arc::new(made_whole(&item, &body))), true),
                None => (item, false),
            },
        }
    });
    let card = move |f: &dyn Fn(&klein_model::items::ChangesItem) -> f64| item.with(|(item, _)| item.changes().map_or(0.0, f));
    let reverted = memo(move || card(&|card| f64::from(card.reverted == Some(true))) > 0.0);
    let more = memo(move || card(&|card| card.more.unwrap_or(0.0)) as usize);
    let listed = memo(move || card(&|card| card.files.len() as f64) as usize);
    let count = memo(move || listed.get() + more.get());
    let fact = memo(move || {
        // Once the files are back as they were, a run on the changed ones says nothing.
        if reverted.get() {
            return None;
        }
        match tests.get() {
            Tested::Unknown => None,
            Tested::Ran(run) => {
                let fact = test_fact(&run);
                Some(Fact { text: fact.text, tone: fact.tone, why: fact.why, at: Some((run.chain, run.item_id)) })
            }
            Tested::Never => item.with(|(item, _)| item.changes().is_some_and(|card| wants_tests(&card.files.iter().map(|file| file.path.as_str()).collect::<Vec<_>>()))).then(|| Fact {
                text: "No test run seen".into(), tone: Tone::Unknown, why: "Klein saw no command in this turn that it knows as a test run.", at: None,
            }),
        }
    });
    let toggle = {
        let e = row_base();
        let feel = Feel::of(e, signal(false));
        e.on_click(move || open.update(|open| *open = !*open)).role(Role::Button).expanded(open).unselectable();
        e.on_hover(move |on| if on { near.set(true) });
        e.on_focus(move |on| if on { near.set(true) });
        let turned = eased(move || if open.get() { 90.0 } else { 0.0 }, BASE, EASE);
        let ink = move || if feel.hover() || feel.key() { foreground() } else { muted() };
        e.bg(move || if feel.hover() { tokens().hover } else { Color::CLEAR }).children([
            words(move || {
                let n = count.get();
                let files = if n == 1 { "file" } else { "files" };
                if reverted.get() { format!("Reverted {n} {files}") } else { format!("{n} {files} changed") }
            }, LINE).color(foreground).one_line().shrink(0.0),
            diff_stat(move || card(&|card| card.files.iter().map(|file| file.additions).sum()) as u32, move || card(&|card| card.files.iter().map(|file| file.deletions).sum()) as u32),
            klein_look::icon(icons::CHEVRON_RIGHT, 12.0).color(ink).rotate(move || turned.get()).shrink(0.0),
        ]).outline(size::RADIUS_SM, -size::FOCUS_RING, move || feel.key())
    };
    let me = cx.clone();
    let said = move |fact: Option<Fact>| {
        let Some(Fact { text, tone, why, at }) = fact else { return hayai::row() };
        let ink = move || match tone {
            Tone::Good => tokens().green,
            Tone::Bad => tokens().rose,
            Tone::Stale => tokens().amber,
            Tone::Unknown => muted(),
        };
        let Some((chain, call)) = at else {
            return col().pad(0.0, 4.0).child(words(text, Type::UI).color(ink)).title(why.to_owned());
        };
        let cx = me.clone();
        let show = move || {
            let segment = format!("{call}:detail");
            cx.show(&RevealRequest { chain: chain.clone(), segment, start: 0, length: 0 }, true);
        };
        item_button(Kind::Inline, false, show, |feel| vec![col().pad(0.0, 4.0).child(underlined(text, LINE, memo(ink), 3.0, move || feel.hover()))])
            .describe(why.to_owned()).title(format!("{why} Click to see the run."))
    };
    let (me, latest) = (cx.clone(), { let id = id.clone(); memo(move || facts.with(|facts| facts.latest_changes.as_ref() == Some(&id))) });
    let turn = row.with(|item| item.changes().map(|card| card.turn_id.clone()).unwrap_or_default());
    let mine = turn.clone();
    let here = memo(move || facts.with(|facts| facts.restoring.as_ref() == Some(&mine)));
    let busy = memo(move || facts.with(|facts| facts.restoring.is_some()));
    let can = memo(move || facts.with(|facts| facts.local && !facts.running) && item.with(|(item, _)| item.changes().is_some_and(|card| card.restorable)) && !reverted.get());
    let actions = hayai::row().shrink(0.0).gap(2.0)
        .child_if(move || facts.with(|facts| facts.local), move || {
            Button::new("Review changes").variant(Variant::Ghost).size(Size::Sm).tip("See every change in this project").on_click(move || app.open_review(SingletonKind::Review)).el()
        })
        .child_if(can, move || {
            let (cx, turn) = (me.clone(), turn.clone());
            let button = Button::new(move || if here.get() { "Restoring…" } else if latest.get() { "Undo" } else { "Restore to before" }.to_owned()).variant(Variant::Ghost).size(Size::Sm).disabled(busy)
                .tip(move || if latest.get() { "Put the files back as they were before this turn" } else { "Put the files back as they were before this turn — later turns' changes are undone too" }.to_owned())
                .lead(move |ink| hayai::row().child_if(here, move || spinner(12.0).color(ink)))
                .on_click(move || cx.app.restore_turn(&cx.id, &turn)).el();
            effect(move || {
                let on = here.get();
                button.semantics(|s| s.busy = on);
            });
            button
        });
    let dim = move || if reverted.get() { 0.6 } else { 1.0 };
    let head = hayai::row().wrap().align(Align::Center).gap_xy(6.0, 0.0).opacity(dim)
        .children([col().pad_each(-8.0, 0.0, 0.0, 0.0).child(toggle), anew(hayai::row().grow().min_w(0.0), fact, said), actions]);
    let me = cx.clone();
    let name = id.clone();
    let list = move || {
        let (cx, name) = (me.clone(), name.clone());
        let git = item.with(|(item, _)| item.changes().is_some_and(|card| card.source == TimelineItemChangesSource::Git));
        let files = move || item.with(|(item, _)| item.changes().map(|card| card.files.iter().take(MOST).map(|file| ChangedFile {
            path: file.path.clone(), old_path: file.old_path.clone(),
            status: match file.status {
                FileDiffStatus::Added => FileStatus::Added,
                FileDiffStatus::Deleted => FileStatus::Deleted,
                FileDiffStatus::Renamed => FileStatus::Renamed,
                _ => FileStatus::Modified,
            },
            additions: file.additions as u32, deletions: file.deletions as u32, patch: Rc::from(file.patch.as_str()), binary: file.binary == Some(true), truncated: file.truncated == Some(true),
        }).collect::<Vec<_>>()).unwrap_or_default());
        let all = col().opacity(dim).each(files, |file| file.path.clone(), move |file| {
            let first = file.peek();
            let chain = reveal::change_file(&name, &first.path);
            let me = cx.clone();
            let look = FileRow {
                numbered: git || patch_has_positions(&first.patch), open: cx.open.get(&chain, false), inline: true,
                open_file: cx.is(|facts| facts.local).then(|| Rc::new(move |path: &str| me.open_file(path, None)) as Rc<dyn Fn(&str)>), actions: None,
            };
            cx.mark(&format!("{chain}:diff"), file_diff(file, look))
        });
        let note = |s: String| col().pad(8.0, 4.0).child(words(s, Type::META).color(muted));
        all.child_if(move || count.get() > listed.get().min(MOST), move || note(format!("{} not listed.", pluralize(count.get() - listed.get().min(MOST), "more file"))));
        if !git {
            all.child(note("As reported by the agent. There was no checkpoint to compare against, so Klein can’t undo these.".into()));
        }
        col().pad(-8.0, 0.0).child(all)
    };
    cx.mark(&id, col().child(head).child_if(move || open.get() && item.with(|item| item.1), list))
}

fn row_base() -> El {
    row().align(Align::Center).gap(8.0).pad(8.0, 4.0).min_h(28.0).min_w(0.0).radius(size::RADIUS_SM)
}
