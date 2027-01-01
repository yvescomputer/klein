//! The branch of a worktree as a graph: this chat's commits on the trunk, what landed on the base beside it, and the
//! conflicts between them. The second lane draws up into the tip once the merge is clean.

use std::rc::Rc;

use hayai::*;
use klein_app::App;
use klein_kit::{Act, Button};
use klein_look::icons;
use klein_look::motion::{EASE, EASE_CSS, SLOW, eased};
use klein_look::{Type, size, tokens, words};
use klein_model::merge_graph::*;
use klein_model::time::now;
use klein_prose::{DiffLook, diff_view};
use klein_wire::{MergePreview, MergeState};

use crate::parts::*;

/// What can be done from the card. Without either it is only looked at.
#[derive(Clone, Default)]
pub struct MergeActions {
    /// Merges the branch.
    pub merge: Option<Act>,
    /// Its chat can be asked to resolve conflicts.
    pub can_ask: bool,
    /// The graph and the status, without the diffs or the buttons.
    pub compact: bool,
}

/// Puts words in the composer of the chat in front, and the keyboard there.
pub fn ask_chat(app: App, text: &str) {
    app.prefill(text);
    app.focus_composer.update(|count| *count += 1);
}

fn shorter(preview: &MergePreview) -> MergePreview {
    let mut shown = preview.clone();
    if shown.commits.len() > 5 {
        shown.omitted += (shown.commits.len() - 5) as f64;
        shown.commits.truncate(5);
    }
    shown
}

pub fn merge_card(app: App, preview: Signal<MergePreview>, busy: Signal<bool>, with: MergeActions) -> El {
    let compact = with.compact;
    let shown = memo(move || preview.with(|preview| if compact { shorter(preview) } else { preview.clone() }));
    let copy = memo(move || shown.with(merge_copy));
    let rows = memo(move || shown.with(|shown| merge_rows(shown, now())));
    let none = memo(move || rows.with(Vec::is_empty));
    // `None`: the first conflict. `Some(None)`: the reader closed it.
    let chosen = signal(None::<Option<String>>);
    col().shrink(0.0).pad_each(EDGE, 4.0, EDGE, 12.0).gap(4.0).play_fade().each(
        move || vec![none.get()],
        |none| *none,
        move |none| {
            if none.peek() {
                return status(copy, true);
            }
            let all = col().gap(4.0);
            let drawn = memo(move || shown.with(merge_signature));
            let join = move || shown.with(|shown| shown.state == MergeState::Clean && !shown.dirty && shown.behind > 0.0);
            all.child(row().children([
                col().w(MERGE_RAIL as f32).shrink(0.0).each(
                    move || vec![drawn.get()],
                    Clone::clone,
                    move |_| rail(untrack(|| rows.with(|rows| merge_paths(rows, join()))), copy),
                ),
                graph_rows(rows),
            ]));
            all.child(status(copy, false));
            all.child_if(memo(move || copy.with(|copy| copy.aside.is_some())), move || {
                aside(move || copy.with(|copy| copy.aside.clone().unwrap_or_default()))
            });
            if !compact {
                all.child(conflicts(shown, chosen));
                let more = memo(move || shown.with(|shown| (shown.conflict_count as usize).saturating_sub(shown.conflicts.len())));
                all.child_if(memo(move || more.get() > 0), move || {
                    aside(move || format!("{} more conflicting {}.", more.get(), if more.get() == 1 { "file" } else { "files" }))
                });
            }
            all.child(actions(app, shown, busy, with.clone()))
        },
    )
}

trait Fade {
    fn play_fade(self) -> Self;
}
impl Fade for El {
    fn play_fade(self) -> El {
        if reduced_motion() { self } else { self.play(EASE_CSS.from(Motion::NONE.opacity(0.0), klein_look::motion::BASE)) }
    }
}

fn aside(text: impl Fn() -> String + 'static) -> El {
    let text = memo(text);
    row().pad_each(MERGE_RAIL as f32, 0.0, 0.0, 0.0).child(words(text, Type::META).color(muted))
}

fn tone_ink(tone: MergeTone) -> Color {
    let t = tokens();
    match tone {
        MergeTone::Branch => t.secondary,
        MergeTone::Base => t.muted,
        MergeTone::Clean => t.green,
        MergeTone::Conflict => t.amber,
        MergeTone::Dirty => t.background,
        MergeTone::Quiet => t.exact.foreground.fade(0.28).into(),
    }
}

fn status(copy: Signal<MergeCopy>, quiet: bool) -> El {
    let tone = memo(move || copy.with(|copy| copy.tone));
    let dot = col().size(6.0, 6.0).radius(3.0).shrink(0.0);
    dot.bg(move || match tone.get() {
        MergeTone::Clean | MergeTone::Conflict => tone_ink(tone.get()),
        MergeTone::Dirty => Color::CLEAR,
        _ => muted(),
    });
    dot.border(1.5, move || if tone.get() == MergeTone::Dirty { muted() } else { Color::CLEAR });
    let text = words(move || copy.with(|copy| copy.status.clone()), Type::META).color(foreground);
    let e = row().min_h(22.0).align(Align::Center).gap(8.0);
    if quiet {
        return e.children([dot, text.shrink(1.0).min_w(0.0)]);
    }
    e.pad_each(MERGE_RAIL as f32, 0.0, 0.0, 0.0).children([
        row().pin(Some(7.0), Some(0.0), None, Some(0.0)).align(Align::Center).child(dot),
        text.shrink(1.0).min_w(0.0),
    ])
}

/// A curve of the graph as a line of points: what is drawn of it is measured along it.
fn points(d: &str) -> Vec<(f32, f32)> {
    let numbers: Vec<f32> = d.split([' ', ',']).filter_map(|part| part.parse().ok()).collect();
    match numbers[..] {
        [x, y, to_x, to_y] => vec![(x, y), (to_x, to_y)],
        [x, y, x1, y1, x2, y2, to_x, to_y] => (0..=24)
            .map(|step| {
                let t = step as f32 / 24.0;
                let u = 1.0 - t;
                let at = |a: f32, b: f32, c: f32, d: f32| u * u * u * a + 3.0 * u * u * t * b + 3.0 * u * t * t * c + t * t * t * d;
                (at(x, x1, x2, to_x), at(y, y1, y2, to_y))
            })
            .collect(),
        _ => vec![],
    }
}
fn part_of(points: &[(f32, f32)], part: f32) -> Path {
    let long = |a: (f32, f32), b: (f32, f32)| (b.0 - a.0).hypot(b.1 - a.1);
    let mut left = points.windows(2).map(|pair| long(pair[0], pair[1])).sum::<f32>() * part;
    let Some(first) = points.first() else { return Path::new() };
    let mut line = Path::new().move_to(first.0, first.1);
    for pair in points.windows(2) {
        let step = long(pair[0], pair[1]);
        if left <= 0.0 {
            break;
        }
        let k = if step > 0.0 { (left / step).min(1.0) } else { 1.0 };
        line = line.line_to(pair[0].0 + (pair[1].0 - pair[0].0) * k, pair[0].1 + (pair[1].1 - pair[0].1) * k);
        left -= step;
    }
    line
}

fn rail(paths: MergePaths, copy: Signal<MergeCopy>) -> El {
    let (width, height) = (paths.width as f32, paths.height as f32);
    // The lines draw themselves over 800 ms.
    let begun = signal(false);
    let drawn = eased(move || if begun.get() { 1.0 } else { 0.0 }, 0.8, EASE);
    begun.set(true);
    let line = |d: &str, spur: bool| {
        let points = points(d);
        let ink = move || if spur { tokens().teal } else { tokens().exact.foreground.fade(0.28).into() };
        path(move || part_of(&points, drawn.get())).stroked(Stroke::new(1.5).cap(Cap::Round), ink).size(width, height).pin(Some(0.0), Some(0.0), None, None)
    };
    let e = col().size(width, height).click_through().semantics(|s| s.hidden = true);
    if !paths.trunk.is_empty() {
        e.child(line(&paths.trunk, false));
    }
    e.children(paths.branches.iter().map(|d| line(d, true)).collect::<Vec<_>>());
    e.children(paths.dots.into_iter().enumerate().map(|(index, dot)| {
        let (radius, tone, tip) = (if dot.tip { 4.0 } else { 3.25 }, dot.tone, dot.tip);
        // A stroke lies half outside of the circle.
        let out = if tone == MergeTone::Dirty { radius + 0.75 } else { radius };
        let circle = col().size(out * 2.0, out * 2.0).radius(out).bg(move || tone_ink(tone));
        if tone == MergeTone::Dirty {
            circle.border(1.5, muted);
        }
        let wait = index.min(12) as f32 * 0.04;
        let place = col().pin(Some(dot.x as f32 - out), Some(dot.y as f32 - out), None, None).child(circle);
        if reduced_motion() {
            return place;
        }
        place.play(EASE.from(Motion::NONE.opacity(0.0).scale(0.6), SLOW).delay(wait));
        effect(move || {
            if tip && copy.with(|copy| matches!(copy.tone, MergeTone::Conflict | MergeTone::Dirty)) {
                circle.looping(Loop::Pulse { period: 1.8, scale: 1.0, opacity: 0.4 });
            }
        });
        place
    }).collect::<Vec<_>>())
}

fn graph_rows(rows: Signal<Vec<MergeRow>>) -> El {
    // The hashes and ages are columns that all rows share, as wide as the widest.
    let small = Type::new(size::TEXT_META, 20.0).body().tabular();
    let column = move |of: fn(&MergeRow) -> Option<&String>| {
        let list = col().shrink(0.0).each(
            move || rows.with(|rows| rows.iter().map(|row| (row.key.clone(), of(row).cloned().unwrap_or_default())).collect::<Vec<_>>()),
            |(key, _)| key.clone(),
            move |item| {
                row().h(MERGE_ROW as f32).align(Align::Center).justify(Justify::End).child(words(move || item.with(|(_, text)| text.clone()), small).color(muted).one_line())
            },
        );
        list
    };
    let titles = col().grow().min_w(0.0).each(
        move || rows.get(),
        |row| row.key.clone(),
        move |item| {
            let quiet = memo(move || item.with(|row| row.tone == MergeTone::Quiet));
            let pill = memo(move || item.with(|row| row.pill.clone()));
            let base = memo(move || item.with(MergeRow::on_base));
            let e = row().h(MERGE_ROW as f32).gap(6.0).align(Align::Center).role(Role::ListItem).label(move || item.with(|row| {
                [Some(&row.title), row.pill.as_ref(), row.hash.as_ref(), row.age.as_ref()].into_iter().flatten().cloned().collect::<Vec<_>>().join(" ")
            }));
            let title = words(move || item.with(|row| row.title.clone()), SMALL).color(move || if quiet.get() { muted() } else { foreground() }).one_line();
            e.child(row().shrink(1.0).min_w(0.0).child(title)).child_if(memo(move || pill.with(Option::is_some)), move || {
                let ink = move || if base.get() { muted() } else { secondary() };
                row().shrink(0.0).max_w(Len::Part(0.46)).child(words(move || pill.get().unwrap_or_default(), SMALL).color(ink).one_line())
            })
        },
    );
    let any = |of: fn(&MergeRow) -> Option<&String>| memo(move || rows.with(|rows| rows.iter().any(|row| of(row).is_some())));
    let (hash, age): (fn(&MergeRow) -> Option<&String>, fn(&MergeRow) -> Option<&String>) = (|row| row.hash.as_ref(), |row| row.age.as_ref());
    row().grow().min_w(0.0).gap(8.0).role(Role::List).label("Commits").child(titles)
        .child_if(any(hash), move || column(hash))
        .child_if(any(age), move || column(age))
}

fn conflicts(shown: Signal<MergePreview>, chosen: Signal<Option<Option<String>>>) -> El {
    let open = memo(move || shown.with(|shown| {
        let there = |path: &String| shown.conflicts.iter().any(|conflict| conflict.path == *path);
        match chosen.get() {
            Some(None) => None,
            Some(Some(path)) if there(&path) => Some(path),
            _ => shown.conflicts.first().map(|conflict| conflict.path.clone()),
        }
    }));
    let some = memo(move || shown.with(|shown| !shown.conflicts.is_empty()));
    let base = memo(move || shown.with(|shown| shown.base.clone()));
    let list = col().gap(4.0).pad_each(MERGE_RAIL as f32, 0.0, 0.0, 0.0).each(
        move || shown.with(|shown| shown.conflicts.clone()),
        |conflict| conflict.path.clone(),
        move |item| {
            let path = item.peek().path;
            let own = path.clone();
            let is_open = memo(move || open.with(|open| open.as_deref() == Some(own.as_str())));
            let (folder, name) = path.rfind('/').map_or(("", path.as_str()), |at| (&path[..at], &path[at + 1..]));
            let own = path.clone();
            let (toggle, _) = bare(size::RADIUS_SM, 1.0, move || chosen.set(Some((!is_open.peek()).then(|| own.clone()))));
            toggle.align(Align::Baseline).gap(6.0).pad(0.0, 2.0).expanded(is_open);
            toggle.child(words(name.to_owned(), SMALL).color(foreground).one_line().shrink(0.0));
            if !folder.is_empty() {
                toggle.child(row().shrink(1.0).min_w(0.0).child(words(folder.to_owned(), SMALL).color(muted).one_line()));
            }
            toggle.child_if(memo(move || item.with(|conflict| conflict.author.is_some())), move || {
                row().shrink(1.0).min_w(0.0).child(words(move || item.with(|conflict| conflict.author.clone().unwrap_or_default()), SMALL).color(muted).one_line())
            });
            let empty = memo(move || item.with(|conflict| conflict.patch.is_empty()));
            col().align(Align::Start).min_w(0.0).child(toggle).child_if(is_open, move || {
                let note = words(
                    move || if empty.get() { "No text to compare in this file.".to_owned() } else { format!("Against {}: added lines are from this branch.", base.get()) },
                    Type::META,
                )
                .color(muted);
                col().w(Len::Part(1.0)).child(note).child_if(memo(move || !empty.get()), move || {
                    let patch = move || item.with(|conflict| Rc::from(conflict.patch.as_str()));
                    let view = diff_view(patch, DiffLook { numbered: false, pad: 4.0, surface: |tokens| tokens.card });
                    col().pad_each(0.0, 4.0, 0.0, 0.0).child(col().max_h(360.0).scroll().radius(size::RADIUS_MD).bg(|| tokens().card).selectable().child(view))
                })
            })
        },
    );
    col().child(list).visible(some)
}

fn actions(app: App, shown: Signal<MergePreview>, busy: Signal<bool>, with: MergeActions) -> El {
    let merge = with.merge.clone();
    let can = merge.is_some();
    let can_merge = memo(move || can && shown.with(|shown| !shown.dirty && shown.ahead > 0.0 && matches!(shown.state, MergeState::Clean) || shown.state.as_str() == "unknown" && !shown.dirty && shown.ahead > 0.0));
    let can_ask = with.can_ask;
    let can_resolve = memo(move || can_ask && shown.with(|shown| !shown.dirty && shown.state == MergeState::Conflict));
    row().wrap().gap(6.0).pad_each(MERGE_RAIL as f32, 0.0, 0.0, 0.0).visible(memo(move || can_merge.get() || can_resolve.get()))
        .child_if(can_resolve, move || {
            Button::new("Resolve conflicts").on_click(move || ask_chat(app, &untrack(|| shown.with(resolve_prompt)))).el()
        })
        .child_if(can_merge, move || {
            let merge = merge.clone();
            Button::new(move || shown.with(|shown| format!("Merge into {}", shown.base)))
                .lead(move |ink| busy_icon(busy, icons::GIT_MERGE, ink))
                .disabled(busy)
                .on_click(move || if let Some(merge) = &merge { merge() })
                .el()
        })
}
