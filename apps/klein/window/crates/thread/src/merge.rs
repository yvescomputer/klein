//! The worktree's branch as a graph: this chat's commits on the trunk, commits that landed on the base beside it, and the
//! conflicts between them. The second lane draws up into the tip once the merge is clean.

use hayai::*;
use klein_app::App;
use klein_kit::{Button, Kind, item_button};
use klein_look::{Type, icons, motion::{BASE, EASE, SLOW, eased}, size, tokens, words};
use klein_model::merge_graph::{Lane, MERGE_ROW, MergeTone, merge_copy, merge_paths, merge_rows, resolve_prompt};
use klein_prose::{DiffLook, diff_view};
use klein_wire::{MergePreview, MergeState};
use std::rc::Rc;

use crate::bits::*;

/// The card of a worktree's merge, for the panel beside a chat and for its details.
#[must_use]
pub struct MergeCard {
    preview: Signal<MergePreview>,
    busy: Signal<bool>,
    compact: bool,
    ask: Option<Rc<dyn Fn(&str)>>,
    merge: Option<Rc<dyn Fn()>>,
}
impl MergeCard {
    pub fn new(preview: Signal<MergePreview>) -> MergeCard {
        MergeCard { preview, busy: signal(false), compact: false, ask: None, merge: None }
    }
    /// A merge is under way.
    pub fn busy(self, busy: impl Fn() -> bool + 'static) -> MergeCard {
        MergeCard { busy: memo(busy), ..self }
    }
    /// Only the graph and the status, without the diffs or the buttons.
    pub fn compact(self) -> MergeCard {
        MergeCard { compact: true, ..self }
    }
    /// Its chat can be asked to resolve conflicts: the prompt goes into its composer.
    pub fn resolves_in(self, app: App, tab: &str) -> MergeCard {
        let tab = tab.to_owned();
        MergeCard {
            ask: Some(Rc::new(move |prompt| {
                app.prefill_tab(&tab, prompt);
                app.focus_composer.update(|n| *n += 1);
            })),
            ..self
        }
    }
    pub fn on_merge(self, f: impl Fn() + 'static) -> MergeCard {
        MergeCard { merge: Some(Rc::new(f)), ..self }
    }

    pub fn el(self) -> El {
        let me = Rc::new(self);
        let preview = me.preview;
        // The first conflict, until the reader chose one or none.
        let chosen = signal(None::<Option<String>>);
        col().dynamic(move || {
            let mut shown = preview.get();
            if me.compact && shown.commits.len() > 5 {
                shown.omitted += shown.commits.len() as f64 - 5.0;
                shown.commits.truncate(5);
            }
            vec![me.draw(&shown, chosen)]
        })
    }

    fn draw(&self, shown: &MergePreview, chosen: Signal<Option<Option<String>>>) -> El {
        let copy = merge_copy(shown);
        let rows = merge_rows(shown, klein_model::time::now());
        let card = col().gap(4.0).pad_each(12.0, 4.0, 12.0, 12.0).play(EASE.from(Motion::NONE.opacity(0.0), BASE));
        let dot = {
            let tone = copy.tone;
            let e = col().size(6.0, 6.0).radius(3.0).shrink(0.0);
            if tone == MergeTone::Dirty { e.border(1.5, muted) } else { e.bg(move || if matches!(tone, MergeTone::Clean | MergeTone::Conflict) { node(tone) } else { muted() }) }
        };
        let status = words(copy.status.clone(), Type::META).color(foreground).min_w(0.0).shrink(1.0);
        if rows.is_empty() {
            return card.child(row().gap(8.0).min_h(22.0).align(Align::Center).children([dot, status]));
        }
        let join = shown.state == MergeState::Clean && !shown.dirty && shown.behind > 0.0;
        let paths = merge_paths(&rows, join);
        let wide = rows.iter().any(|row| row.hash.is_some() || row.age.is_some());
        let table = grid([Track::Fr(1.0), Track::Auto, Track::Auto]).gap_xy(8.0, 0.0).role(Role::List);
        for line in &rows {
            let quiet = line.tone == MergeTone::Quiet;
            let main = row().gap(6.0).min_w(0.0).min_h(MERGE_ROW as f32).align(Align::Center).pad_each(36.0, 0.0, 0.0, 0.0).child(words(line.title.clone(), Type::META).color(move || if quiet { muted() } else { foreground() }).one_line().min_w(0.0).shrink(1.0));
            if let Some(pill) = &line.pill {
                let base = line.lane == Lane::Base;
                main.child(words(pill.clone(), Type::META).color(move || if base { muted() } else { tokens().secondary }).one_line().shrink(0.0).max_w(Len::Part(0.46)));
            }
            if line.hash.is_none() && line.age.is_none() {
                table.child(if wide { main.span(3, 1) } else { main });
                continue;
            }
            let fact = |s: &Option<String>| row().align(Align::Center).justify(Justify::End).child(words(s.clone().unwrap_or_default(), Type::META.tabular()).color(muted).one_line());
            table.children([main, fact(&line.hash), fact(&line.age)]);
        }
        let live = matches!(copy.tone, MergeTone::Conflict | MergeTone::Dirty);
        let (trunk, spurs) = (Path::svg(&paths.trunk).unwrap_or_default(), paths.branches.iter().filter_map(|d| Path::svg(d).ok()).collect::<Vec<_>>());
        let drawn = signal(false);
        let part = eased(move || if drawn.get() { 1.0 } else { 0.0 }, 0.8, EASE);
        drawn.set(true);
        let rail = canvas(move |p| {
            let part = part.get();
            // The line is drawn on from its start: one dash that grows over its length.
            let long = 2.0 * p.h() + 60.0;
            let stroke = || if part >= 1.0 { Stroke::new(1.5) } else { Stroke::new(1.5).dash(&[part * long, long], 0.0) };
            p.stroke(&trunk, stroke(), klein_look::fade(foreground(), 0.28));
            for spur in &spurs {
                p.stroke(spur, stroke(), tokens().teal);
            }
        }).size(paths.width as f32, paths.height as f32).pin(Some(0.0), Some(0.0), None, None).click_through();
        let nodes = paths.dots.iter().enumerate().map(|(at, dot)| {
            let (r, tone) = (if dot.tip { 4.0 } else { 3.25f32 }, dot.tone);
            let e = col().size(r * 2.0, r * 2.0).radius(r).pin(Some(dot.x as f32 - r), Some(dot.y as f32 - r), None, None).click_through();
            if tone == MergeTone::Dirty { e.bg(|| tokens().background).border(1.5, muted) } else { e.bg(move || node(tone)) };
            let wait = at.min(12) as f32 * 0.04;
            e.play(EASE.from(Motion::NONE.opacity(0.0).scale(0.6), SLOW).delay(wait));
            if dot.tip && live && !reduced_motion() {
                return col().fill().click_through().child(e).play(Keys::from(Motion::NONE).to(0.9, Motion::NONE.opacity(0.45)).to(0.9, Motion::NONE).forever());
            }
            e
        });
        let graph = col().child(rail).children(nodes.collect::<Vec<_>>()).child(table);
        card.child(graph);
        card.child(row().min_h(22.0).align(Align::Center).pad_each(36.0, 0.0, 0.0, 0.0).child(status).child(col().pin(Some(7.0), Some(8.0), None, None).child(dot)));
        if let Some(aside) = &copy.aside {
            card.child(words(aside.clone(), Type::META).color(muted).pad_each(36.0, 0.0, 0.0, 0.0));
        }
        if !self.compact {
            self.conflicts(shown, chosen, card);
        }
        card
    }

    fn conflicts(&self, shown: &MergePreview, chosen: Signal<Option<Option<String>>>, card: El) {
        if !shown.conflicts.is_empty() {
            let paths: Vec<String> = shown.conflicts.iter().map(|one| one.path.clone()).collect();
            let open = memo(move || match chosen.get() {
                Some(None) => None,
                Some(Some(path)) if paths.contains(&path) => Some(path),
                _ => paths.first().cloned(),
            });
            card.child(col().gap(4.0).pad_each(36.0, 0.0, 0.0, 0.0).role(Role::List).children(shown.conflicts.iter().map(|one| {
                let (folder, name) = one.path.rsplit_once('/').map_or(("", one.path.as_str()), |(folder, name)| (folder, name));
                let mine = one.path.clone();
                let on = memo(move || open.with(|open| open.as_ref() == Some(&mine)));
                let (name, folder, who, path) = (name.to_owned(), folder.to_owned(), one.author.clone(), one.path.clone());
                let head = item_button(Kind::Disclosure, false, move || chosen.set(Some(if on.peek() { None } else { Some(path.clone()) })), |_| {
                    let mut all = vec![words(name, LINE_META).color(foreground).one_line().shrink(0.0)];
                    all.extend([Some(folder).filter(|folder| !folder.is_empty()), who].into_iter().flatten().map(|s| words(s, Type::META).color(muted).one_line().min_w(0.0).shrink(1.0)));
                    all
                }).gap(6.0).pad(0.0, 2.0).bg(Color::CLEAR).align_self(Align::Start).expanded(on);
                let (patch, note) = (Rc::<str>::from(one.patch.as_str()), format!("Against {}: added lines are from this branch.", shown.base));
                col().min_w(0.0).child(head).child_if(on, move || {
                    if patch.is_empty() {
                        return words("No text to compare in this file.", Type::META).color(muted);
                    }
                    let patch = patch.clone();
                    let view = col().max_h(360.0).scroll().scrollbars(Bars::Never).focus_ring(false).child(col().pad(0.0, 4.0).child(diff_view(move || patch.clone(), DiffLook { numbered: false, pad: 0.0, surface: |tokens| tokens.card })));
                    col().gap(4.0).children([
                        words(note.clone(), Type::META).color(muted),
                        col().radius(size::RADIUS_MD).bg(|| tokens().card).clip().children([view, klein_kit::scrollbar(view, klein_kit::Bar::PAGE)]),
                    ])
                })
            }).collect::<Vec<_>>()));
        }
        let more = shown.conflict_count as i64 - shown.conflicts.len() as i64;
        if more > 0 {
            card.child(words(format!("{more} more conflicting {}.", if more == 1 { "file" } else { "files" }), Type::UI).color(muted).pad_each(36.0, 0.0, 0.0, 0.0));
        }
        let can_merge = self.merge.clone().filter(|_| !shown.dirty && shown.ahead > 0.0 && matches!(shown.state, MergeState::Clean | MergeState::UnknownWord));
        let can_ask = self.ask.clone().filter(|_| !shown.dirty && shown.state == MergeState::Conflict);
        if can_merge.is_none() && can_ask.is_none() {
            return;
        }
        let buttons = row().wrap().gap(6.0).pad_each(36.0, 0.0, 0.0, 0.0);
        if let Some(ask) = can_ask {
            let prompt = resolve_prompt(shown);
            buttons.child(Button::new("Resolve conflicts").on_click(move || ask(&prompt)).el());
        }
        if let Some(merge) = can_merge {
            let busy = self.busy;
            buttons.child(Button::new(format!("Merge into {}", shown.base)).disabled(busy).lead(move |ink| row().size(12.0, 12.0).swap(busy, move |busy| {
                if busy { klein_kit::spinner(12.0) } else { klein_look::icon(icons::GIT_MERGE, 12.0).color(ink) }
            })).on_click(move || merge()).el());
        }
        card.child(buttons);
    }
}

fn node(tone: MergeTone) -> Color {
    let t = tokens();
    match tone {
        MergeTone::Branch => t.secondary,
        MergeTone::Base => t.muted,
        MergeTone::Clean => t.green,
        MergeTone::Conflict => t.amber,
        _ => klein_look::fade(t.foreground, 0.28),
    }
}
