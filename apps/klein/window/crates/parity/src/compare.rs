//! What is missing, moved or looks different, the worst first.

use crate::{pixels::{self, Edge, Ink, Side, far, hex}, seen::*};
use hayai::Rect;
use serde_json::{Value, json};
use std::collections::BTreeMap;

/// What was found wrong, with everything it is true of in the same way.
#[derive(Clone, Debug)]
pub struct Finding {
    /// missing, extra, moved, size, text, color, behind, role, edge, icon or pixels.
    pub kind: &'static str,
    /// The higher, the worse.
    pub weight: f32,
    /// What is wrong, without what it is wrong with.
    pub what: String,
    /// The first few it is true of.
    pub with: Vec<String>,
    pub count: usize,
    /// Around the first of them, in the reference.
    pub place: Rect,
}

impl std::fmt::Display for Finding {
    fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
        let more = if self.count > self.with.len() { format!(" and {} more", self.count - self.with.len()) } else { String::new() };
        write!(f, "{:8}{}{}{}{more}", self.kind, self.what, if self.what.is_empty() || self.with.is_empty() { "" } else { ": " }, self.with.join("; "))
    }
}

#[derive(Clone, Debug)]
pub struct Report {
    pub findings: Vec<Finding>,
    /// Texts, controls and icons that can be seen in the reference, and how many of them are as they should be.
    pub items: usize,
    pub good: usize,
    pub apart: pixels::Apart,
}

impl Report {
    pub fn json(&self) -> Value {
        let list = |r: Rect| json!([r.x, r.y, r.w, r.h]);
        json!({
            "items": self.items, "good": self.good, "raw": self.apart.raw, "visible": self.apart.visible,
            "findings": self.findings.iter().map(|f| json!({"kind": f.kind, "weight": f.weight, "what": f.what, "with": f.with, "count": f.count, "place": list(f.place)})).collect::<Vec<_>>(),
        })
    }
    /// How many things of one kind are wrong.
    pub fn count(&self, kind: &str) -> usize {
        self.findings.iter().filter(|f| f.kind == kind).map(|f| f.count).sum()
    }
}

fn n(v: f32) -> String {
    let s = format!("{v:.1}");
    s.strip_suffix(".0").unwrap_or(&s).replace("-0", if s == "-0.0" { "0" } else { "-0" })
}
fn signed(v: f32) -> String {
    if v.abs() < 0.05 { "0".into() } else if v > 0.0 { format!("+{}", n(v)) } else { n(v) }
}
fn place(r: Rect) -> String {
    format!("{},{} {}x{}", n(r.x), n(r.y), n(r.w), n(r.h))
}
fn short(s: &str) -> String {
    let one: Vec<&str> = s.split_whitespace().collect();
    let one = one.join(" ");
    if one.chars().count() > 44 { one.chars().take(43).chain(['\u{2026}']).collect() } else { one }
}
fn called(i: &Item) -> String {
    let class = i.class.split(' ').take(2).collect::<Vec<_>>().join(".");
    match i.kind {
        Kind::Text => format!("\"{}\"", short(&i.name)),
        Kind::Icon => format!("icon {}", i.name),
        Kind::Box => format!(".{class}"),
        _ if i.name.trim().is_empty() => format!("{} .{class}", i.role),
        _ => format!("{} \"{}\"", i.role, short(&i.name)),
    }
}
fn called_at(i: &Item) -> String {
    format!("{} at {}", called(i), place(i.rect))
}

/// Findings that say the same about several things become one.
#[derive(Default)]
struct Notes(BTreeMap<(&'static str, String), (Finding, Vec<Rect>)>);
impl Notes {
    fn add(&mut self, kind: &'static str, weight: f32, what: String, with: String, at: Rect) {
        let (f, seen) = self.0.entry((kind, what.clone())).or_insert_with(|| (Finding { kind, weight: 0.0, what, with: vec![], count: 0, place: at }, vec![]));
        if f.with.contains(&with) && seen.contains(&at) {
            return;
        }
        seen.push(at);
        // The second one matters, the thirtieth hardly more than the twentieth.
        f.weight = f.weight.max(weight) + weight * 0.15 / (1.0 + f.count as f32 * 0.1);
        f.count += 1;
        // What is not there has to be known by name. Of what is moved, the first few show where to look.
        if f.with.len() < if matches!(kind, "missing" | "extra") { 12 } else { 3 } {
            f.with.push(with);
        }
    }
}

const INTERACTIVE: [&str; 2] = ["button", "link"];
/// Whether two roles say the same to people. Hayai has no name for some of ARIA's.
fn same_role(want: &str, got: &str) -> bool {
    let family = |r: &str| match r {
        "menuitem" | "menuitemradio" | "menuitemcheckbox" => 1,
        "option" | "listitem" | "row" | "treeitem" => 2,
        "textbox" | "searchbox" => 3,
        "combobox" => 4,
        _ => 0,
    };
    want == got || family(want) != 0 && family(want) == family(got) || want == "combobox" && matches!(got, "textbox" | "button") || want == "button" && got == "combobox"
}
/// Running times are a second apart when the page's timer was about to tick.
fn same_but_time(a: &str, b: &str) -> bool {
    let seconds = |s: &str| {
        let (mut all, mut number, mut any) = (0.0, 0.0, false);
        for c in s.chars() {
            match c {
                '0'..='9' => number = number * 10.0 + c.to_digit(10).unwrap_or(0) as f32,
                _ => {
                    let unit = match c { 's' => 1.0, 'm' => 60.0, 'h' => 3600.0, _ => 0.0 };
                    any |= unit > 0.0 && number > 0.0;
                    all += number * unit;
                    number = 0.0;
                }
            }
        }
        any.then_some(all)
    };
    matches!((seconds(a), seconds(b)), (Some(x), Some(y)) if (x - y).abs() <= 2.0) && without_numbers(a).replace("#m", "").replace("#s", "") == without_numbers(b).replace("#m", "").replace("#s", "")
}
/// They say the same once the holes are cut out of both: Hayai may have a hidden shortcut in a button's name or not.
fn fits_holes(want: &Item, got: &str) -> bool {
    let cut = |s: &str| want.holes.iter().fold(key(s), |mut left, h| {
        if let Some(at) = left.find(&key(h)) {
            left.replace_range(at..at + key(h).len(), "");
        }
        left
    });
    !want.holes.is_empty() && cut(&want.name) == cut(got)
}

/// Whether that is what stands over the control or before it.
fn by_label(want: &Shot, control: &Item, name: &str) -> bool {
    let middle = |r: Rect| r.y + r.h / 2.0;
    want.items.iter().any(|i| i.kind == Kind::Text && key(&i.name) == key(name) && i.rect.x <= control.rect.x + 1.0 && (-10.0..=40.0).contains(&(middle(control.rect) - middle(i.rect))))
}

/// Pairs what belongs together, the closest first. Each is used once.
fn pair(want: &[usize], got: &[usize], like: impl Fn(usize, usize) -> Option<f32>) -> Vec<(usize, usize)> {
    let mut all: Vec<(f32, usize, usize)> = want.iter().flat_map(|w| got.iter().map(move |g| (*w, *g))).filter_map(|(w, g)| Some((like(w, g)?, w, g))).collect();
    all.sort_by(|a, b| a.0.total_cmp(&b.0).then(a.1.cmp(&b.1)).then(a.2.cmp(&b.2)));
    let (mut used_w, mut used_g, mut out) = (vec![], vec![], vec![]);
    for (_, w, g) in all {
        if !used_w.contains(&w) && !used_g.contains(&g) {
            used_w.push(w);
            used_g.push(g);
            out.push((w, g));
        }
    }
    out
}

struct Work<'a> {
    want: &'a Shot,
    got: &'a Shot,
    notes: Notes,
    near: f32,
    bad: Vec<usize>,
    /// Findings about these are about the control around it already.
    missing: Vec<Rect>,
}

/// `near` is how far something may be off, in logical pixels.
pub fn compare(want: &Shot, got: &Shot, region: Rect, near: f32) -> (Report, pixels::Map) {
    let mut w = Work { want, got, notes: Notes::default(), near, bad: vec![], missing: vec![] };
    let (kw, kg) = (want.scale(), got.scale());
    let of = |s: &Shot, kind: Kind| -> Vec<usize> { (0..s.items.len()).filter(|i| s.items[*i].kind == kind && area(cut(s.items[*i].seen, region)) > 0.0).collect() };
    let seen = |i: &Item| !i.hidden && !i.covered && cut(i.seen, region).w * cut(i.seen, region).h >= area(i.seen) * 0.5;
    let inked = |s: &Shot, k: f32, i: &Item| pixels::ink(&s.picture, k, i.ink, &i.others).is_some();
    let mut counted: Vec<usize> = vec![];

    // ---- Controls and what has a name ----
    for kind in [Kind::Control, Kind::Group] {
        let (a, mut b) = (of(want, kind), of(got, kind));
        if kind == Kind::Group {
            // A name is a name, whatever it is on.
            b.extend(of(got, Kind::Control));
        } else {
            b.extend(of(got, Kind::Group));
        }
        let shown: Vec<usize> = a.iter().copied().filter(|i| seen(&want.items[*i]) && (kind == Kind::Group || inked(want, kw, &want.items[*i]))).collect();
        if kind == Kind::Control {
            counted.extend(&shown);
        }
        let named = pair(&a, &b, |x, y| {
            let (x, y) = (&want.items[x], &got.items[y]);
            let same = key(&x.name) == key(&y.name) || fits_holes(x, &y.name) || same_but_time(&key(&x.name), &key(&y.name));
            (same && !key(&x.name).is_empty()).then(|| apart(x.rect, y.rect) + if same_role(&x.role, &y.role) || kind == Kind::Group { 0.0 } else { 30.0 })
        });
        let rest = |v: &[usize], used: &dyn Fn(usize) -> bool| -> Vec<usize> { v.iter().copied().filter(|i| !used(*i)).collect() };
        let (a, b) = (rest(&a, &|i| named.iter().any(|p| p.0 == i)), rest(&b, &|i| named.iter().any(|p| p.1 == i)));
        // The same place and the same use, but called otherwise.
        let placed = if kind == Kind::Group { vec![] } else {
            pair(&a, &b, |x, y| {
                let (x, y) = (&want.items[x], &got.items[y]);
                let share = overlap(x.rect, y.rect);
                (share > 0.5 && y.kind == Kind::Control && !x.hidden).then_some(1.0 - share)
            })
        };
        for (x, y) in &placed {
            let (i, j) = (&want.items[*x], &got.items[*y]);
            if key(&i.name).is_empty() || !seen(i) || i.labelled && by_label(want, i, &j.name) {
                continue;
            }
            w.notes.add("name", 30.0, String::new(), format!("{} at {} is called \"{}\"", called(i), place(i.rect), short(&j.name)), i.rect);
            w.bad.push(*x);
        }
        for (x, y) in named.iter().chain(&placed) {
            let (i, j) = (&want.items[*x], &got.items[*y]);
            if !shown.contains(x) {
                continue;
            }
            if kind == Kind::Control && !same_role(&i.role, &j.role) {
                w.notes.add("role", if INTERACTIVE.contains(&i.role.as_str()) { 25.0 } else { 15.0 }, format!("is {} and should be {}", if j.role.is_empty() { "nothing" } else { &j.role }, i.role), called_at(i), i.rect);
                w.bad.push(*x);
            }
            let moved = (j.rect.x - i.rect.x, j.rect.y - i.rect.y);
            let size = (j.rect.w - i.rect.w, j.rect.h - i.rect.h);
            let bigger = size.0.abs() > near || size.1.abs() > near;
            if bigger {
                let weight = if kind == Kind::Group { 3.0 } else { 8.0 } + size.0.abs().max(size.1.abs()).min(30.0) * 0.4;
                w.notes.add("size", weight, format!("{} wide, {} high", signed(size.0), signed(size.1)), format!("{}, not {}x{}", called_at(j), n(i.rect.w), n(i.rect.h)), i.rect);
                w.bad.push(*x);
            } else if moved.0.abs() > near || moved.1.abs() > near {
                w.moved(moved, i);
                w.bad.push(*x);
            }
        }
        for x in rest(&a, &|i| placed.iter().any(|p| p.0 == i)).into_iter().filter(|x| shown.contains(x)) {
            let i = &want.items[x];
            let big = (area(i.seen) / 400.0).sqrt().min(12.0);
            w.notes.add("missing", if kind == Kind::Group { 12.0 } else { 60.0 + big }, String::new(), called_at(i), i.rect);
            if kind == Kind::Control {
                w.missing.push(i.rect);
                w.bad.push(x);
            }
        }
        if kind == Kind::Control {
            for y in rest(&b, &|i| placed.iter().any(|p| p.1 == i)) {
                let j = &got.items[y];
                let real = j.kind == Kind::Control && !matches!(j.role.as_str(), "listitem" | "row");
                if real && seen(j) && inked(got, kg, j) {
                    w.notes.add("extra", 40.0, String::new(), called_at(j), j.rect);
                }
            }
        }
    }

    // ---- Words ----
    let (a, b) = (of(want, Kind::Text), of(got, Kind::Text));
    let shown: Vec<usize> = a.iter().copied().filter(|i| seen(&want.items[*i]) && inked(want, kw, &want.items[*i])).collect();
    counted.extend(&shown);
    let same = pair(&a, &b, |x, y| {
        let (x, y) = (&want.items[x], &got.items[y]);
        let (p, q) = (key(&x.name), key(&y.name));
        (p == q || fits_holes(x, &y.name) || same_but_time(&p, &q)).then(|| apart(x.rect, y.rect))
    });
    let (mut a, mut b): (Vec<_>, Vec<_>) = (a.into_iter().filter(|i| !same.iter().any(|p| p.0 == *i)).collect(), b.into_iter().filter(|i| !same.iter().any(|p| p.1 == *i)).collect());
    for (x, y) in &same {
        if shown.contains(x) {
            w.look(*x, &got.items[*y]);
        }
    }
    // One side has it in several pieces, or as part of more.
    let mut pieces: Vec<(usize, Vec<usize>)> = vec![];
    for &x in &a {
        let i = &want.items[x];
        let k = key(&i.name);
        let found: Vec<usize> = b.iter().copied().filter(|y| {
            let j = &got.items[*y];
            let q = key(&j.name);
            area(cut(grown(i.rect, 6.0), j.rect)) > 0.0 && !q.is_empty() && (k.contains(&q) || q.contains(&k))
        }).collect();
        let letters: usize = found.iter().map(|y| key(&got.items[*y].name).chars().count()).sum();
        if letters * 10 >= k.chars().count() * 6 && !k.is_empty() {
            pieces.push((x, found));
        }
    }
    for (x, _) in &pieces {
        if shown.contains(x) {
            w.look(*x, &want.items[*x].clone());
        }
    }
    a.retain(|i| !pieces.iter().any(|p| p.0 == *i));
    b.retain(|i| !pieces.iter().any(|p| p.1.contains(i)));
    let placed = pair(&a, &b, |x, y| {
        let (x, y) = (&want.items[x], &got.items[y]);
        // A label and its button are at the same place, but one line of text is not another.
        let share = overlap(x.rect, y.rect);
        (share > 0.3).then_some(1.0 - share)
    });
    for (x, y) in &placed {
        let (i, j) = (&want.items[*x], &got.items[*y]);
        if shown.contains(x) {
            w.notes.add("text", 45.0, String::new(), format!("{} reads \"{}\"", called_at(i), short(&j.name)), i.rect);
            w.bad.push(*x);
        }
    }
    for x in a.into_iter().filter(|x| !placed.iter().any(|p| p.0 == *x) && shown.contains(x)) {
        let i = &want.items[x];
        if w.missing.iter().any(|m| overlap(cut(*m, i.rect), i.rect) > 0.9) {
            w.bad.push(x);
            continue;
        }
        // Something that paints its own text has no words in the tree.
        let (p, q) = (pixels::ink(&want.picture, kw, i.ink, &i.others), pixels::ink(&got.picture, kg, i.ink, &i.others));
        if let (Some(p), Some(q)) = (p, q) && (p.at.0 - q.at.0).abs() < 0.5 && (p.at.1 - q.at.1).abs() < 0.5 && (q.mass / p.mass - 1.0).abs() < 0.15 && (q.spread.0 / p.spread.0 - 1.0).abs() < 0.02 {
            continue;
        }
        w.notes.add("missing", 50.0 + (area(i.seen) / 400.0).sqrt().min(12.0), String::new(), called_at(i), i.rect);
        w.bad.push(x);
    }
    for y in b.into_iter().filter(|y| !placed.iter().any(|p| p.1 == *y)) {
        let j = &got.items[y];
        if seen(j) && inked(got, kg, j) {
            w.notes.add("extra", 35.0, String::new(), called_at(j), j.rect);
        }
    }

    // ---- Icons ----
    let (a, b) = (of(want, Kind::Icon), of(got, Kind::Icon));
    let found = pair(&a, &b, |x, y| {
        let (x, y) = (&want.items[x], &got.items[y]);
        let like = (x.rect.w - y.rect.w).abs() <= 2.5 && (x.rect.h - y.rect.h).abs() <= 2.5 && apart(x.rect, y.rect) < 24.0;
        (like && !y.hidden && (y.name.is_empty() || y.name == x.name)).then(|| apart(x.rect, y.rect))
    });
    for x in a {
        let i = &want.items[x];
        if !seen(i) || i.moving || w.missing.iter().any(|m| area(cut(*m, i.rect)) > 0.0) {
            continue;
        }
        let Some(p) = pixels::ink(&want.picture, kw, i.seen, &[]).filter(|p| believable(i, p)) else { continue };
        counted.push(x);
        let at = found.iter().find(|f| f.0 == x).map_or(i.seen, |f| got.items[f.1].seen);
        let Some(q) = pixels::ink(&got.picture, kg, at, &[]) else {
            w.notes.add("missing", 30.0, String::new(), called_at(i), i.rect);
            w.bad.push(x);
            continue;
        };
        let d = (q.at.0 - p.at.0, q.at.1 - p.at.1);
        // Moved by a whole pixel: another drawing has its weight elsewhere too.
        let odd = pixels::unlike(&want.picture, kw, &p, &got.picture, kg, &q, i.rect.w.max(i.rect.h) / 2.0);
        if odd > 0.6 {
            w.notes.add("icon", 22.0, "looks different".into(), called_at(i), i.rect);
            w.bad.push(x);
            continue;
        }
        if d.0.abs() > near || d.1.abs() > near {
            w.moved(d, i);
            w.bad.push(x);
        }
        w.colors(x, &p, &q);
    }

    // ---- Boxes ----
    for &x in &of(want, Kind::Box) {
        let i = &want.items[x];
        if i.hidden || i.covered || i.moving || w.missing.iter().any(|m| overlap(*m, i.rect) > 0.9) {
            continue;
        }
        let mut sides = vec![];
        for side in [Side::Left, Side::Top, Side::Right, Side::Bottom] {
            let whole = match side {
                Side::Left => i.seen.x == i.rect.x,
                Side::Top => i.seen.y == i.rect.y,
                Side::Right => (i.seen.x + i.seen.w - i.rect.x - i.rect.w).abs() < 0.01,
                Side::Bottom => (i.seen.y + i.seen.h - i.rect.y - i.rect.h).abs() < 0.01,
            };
            if whole && area(cut(i.seen, region)) >= area(i.seen) * 0.99 && let Some(e) = pixels::edge(&want.picture, kw, &got.picture, kg, i.seen, side) {
                sides.push((side, e));
            }
        }
        for (side, e) in &sides {
            if let Edge::Moved(d) = e && d.abs() > near {
                w.notes.add("edge", 10.0 + d.abs().min(10.0), format!("{} edge moved by {}", format!("{side:?}").to_lowercase(), signed(*d)), called_at(i), i.rect);
            }
        }
        // What is inside says more than its border, and that more than what is around it.
        let unlike = |n: usize| sides.iter().filter_map(move |s| if let Edge::Unlike(a, b) = s.1 { (far(a[n], b[n]) >= 5.0).then_some((s.0, a[n], b[n])) } else { None });
        for (n, name) in [(2, "fill"), (1, "border"), (0, "around it")] {
            if let Some((_, a, b)) = unlike(n).next() {
                let on: Vec<String> = unlike(n).map(|s| format!("{:?}", s.0).to_lowercase()).collect();
                let on = if n == 2 || on.len() == 4 { String::new() } else { format!(" {}", on.join(" and ")) };
                w.notes.add("edge", 7.0 - 0.5 * (2 - n) as f32 + far(a, b).min(80.0) * 0.2, format!("{name}{on} is {} and should be {}", hex(b), hex(a)), called_at(i), i.rect);
                break;
            }
        }
    }

    // ---- Everything else ----
    let moving: Vec<Rect> = want.items.iter().filter(|i| i.moving && !i.hidden && i.kind != Kind::Box).map(|i| i.seen).collect();
    let map = pixels::map(&want.picture, &got.picture, kw, region, &moving);
    let apart = map.apart(kw);
    let (mut findings, places): (Vec<Finding>, Vec<Vec<Rect>>) = w.notes.0.into_values().unzip();
    for (spot, share) in &apart.spots {
        // Only what nothing above says something about.
        let small = area(*spot) < 300.0 && *share < 0.2;
        if *share > 0.03 && !small && !places.iter().flatten().any(|p| area(cut(grown(*p, 4.0), *spot)) > 0.0) {
            let near = want.items.iter().filter(|i| !i.hidden && i.kind != Kind::Text && area(cut(i.seen, *spot)) > area(*spot) * 0.6).min_by(|a, b| area(a.seen).total_cmp(&area(b.seen)));
            findings.push(Finding {
                kind: "pixels", weight: 5.0 + (area(*spot) / 900.0).sqrt().min(20.0), what: format!("{:.0} % differ at {}", share * 100.0, place(*spot)), with: near.map(|i| format!("in {}", called(i))).into_iter().collect(), count: 1, place: *spot,
            });
        }
    }
    findings.sort_by(|a, b| b.weight.total_cmp(&a.weight).then(a.place.y.total_cmp(&b.place.y)).then(a.place.x.total_cmp(&b.place.x)));
    counted.sort_unstable();
    counted.dedup();
    let good = counted.iter().filter(|i| !w.bad.contains(i)).count();
    (Report { findings, items: counted.len(), good, apart }, map)
}

/// The colour that was measured is the one the stylesheet says. Otherwise something lies over it, and the measure is of that.
fn believable(i: &Item, ink: &Ink) -> bool {
    let Some(css) = &i.css else { return true };
    let a = css.color[3];
    let should: pixels::Rgb = std::array::from_fn(|n| css.color[n] * a + ink.behind[n] * (1.0 - a));
    // Thin letters never reach their full colour.
    far(should, ink.color) < 20.0 + 0.25 * far(should, ink.behind)
}

impl Work<'_> {
    fn moved(&mut self, d: (f32, f32), i: &Item) {
        // To half pixels, so that what moved together is listed together.
        let d = ((d.0 * 2.0).round() / 2.0, (d.1 * 2.0).round() / 2.0);
        self.notes.add("moved", 14.0 + d.0.abs().max(d.1.abs()).min(40.0) * 0.6, format!("by {},{}", signed(d.0), signed(d.1)), called_at(i), i.rect);
    }

    fn colors(&mut self, x: usize, p: &Ink, q: &Ink) {
        let i = &self.want.items[x];
        if far(p.behind, q.behind) > 3.0 {
            let much = far(p.behind, q.behind);
            self.notes.add("behind", 10.0 + much.min(100.0) * 0.2, format!("{} and should be {}", hex(q.behind), hex(p.behind)), format!("behind {}", called_at(i)), i.rect);
            self.bad.push(x);
        }
        if !i.moving && far(p.color, q.color) > 12.0 {
            let much = far(p.color, q.color);
            // The stylesheet's own colour is the one to look for in the tokens. Thin letters measure a little weaker.
            let should = i.css.as_ref().map_or(p.color, |c| std::array::from_fn(|n| c.color[n] * c.color[3] + p.behind[n] * (1.0 - c.color[3])));
            self.notes.add("color", 9.0 + much.min(120.0) * 0.15, format!("{} and should be {}", hex(q.color), hex(should)), called_at(i), i.rect);
            self.bad.push(x);
        }
    }

    /// Where the letters are and how they look.
    fn look(&mut self, x: usize, j: &Item) {
        let (i, near) = (&self.want.items[x], self.near);
        let whole = area(i.seen) > area(i.rect) * 0.98;
        // What is cut off is compared at its own place, or other parts of it would be looked at.
        // So is a field, whose box is larger than its words in Hayai: the box would be taken for a part of them.
        let there = if whole && !i.field { j.ink } else { i.ink };
        let want = pixels::ink(&self.want.picture, self.want.scale(), i.ink, &i.others).filter(|p| believable(i, p));
        let got = pixels::ink(&self.got.picture, self.got.scale(), there, if i.others.is_empty() { &j.others } else { &i.others });
        let css = i.css.clone();
        let Some(p) = want else {
            // Something lies over it, so only the tree can tell. Boxes of text may be wider than the words.
            let (a, b) = (i.rect, j.rect);
            let side = |a0: f32, a1: f32, b0: f32, b1: f32| [b0 - a0, b1 - a1, (b0 + b1 - a0 - a1) / 2.0].into_iter().min_by(|x, y| x.abs().total_cmp(&y.abs())).unwrap();
            let d = (side(a.x, a.x + a.w, b.x, b.x + b.w), middle(b).1 - middle(a).1);
            if d.0.abs() > near + 0.5 || d.1.abs() > near + 0.75 {
                self.moved(d, i);
                self.bad.push(x);
            }
            return;
        };
        let Some(q) = got else {
            self.notes.add("missing", 45.0, "in the tree, but not to be seen".into(), called_at(i), i.rect);
            self.bad.push(x);
            return;
        };
        let said = css.map(|c| format!(" (should be {}/{} weight {})", n(c.size), n(c.line), n(c.weight))).unwrap_or_default();
        let (wide, high) = (q.spread.0 / p.spread.0.max(0.1), q.spread.1 / p.spread.1.max(0.1));
        // A running time has other digits, and the width of those changes where the rest is.
        let k = key(&i.name);
        let other = same_but_time(&k, &k) || k != key(&j.name) && without_numbers(&i.name) != i.name;
        let lines = !i.field && i.ink.h > i.css.as_ref().map_or(20.0, |c| c.line) * 1.5;
        let letters = key(&i.name).chars().count();
        let mut d = (q.at.0 - p.at.0, q.at.1 - p.at.1);
        // One or two letters do not say enough about widths.
        let stretched = letters > 2 && !other && (wide - 1.0).abs() > 0.012 && ((q.ends.1 - q.ends.0) - (p.ends.1 - p.ends.0)).abs() > if i.field { 3.0 } else { near.max(0.75) };
        if stretched || lines && (high - 1.0).abs() > 0.02 {
            let what = if lines && (high - 1.0).abs() > 0.02 { "lines break or stand otherwise".to_string() } else { format!("{:.0} % {}", (wide - 1.0).abs() * 100.0, if wide > 1.0 { "wider" } else { "narrower" }) };
            self.notes.add("text", 20.0 + ((wide - 1.0).abs() * 100.0).min(20.0), what, format!("{}{said}", called_at(i)), i.rect);
            self.bad.push(x);
            d = (q.ends.0 - p.ends.0, if lines { 0.0 } else { d.1 });
            if [q.ends.1 - p.ends.1, (q.ends.0 + q.ends.1 - p.ends.0 - p.ends.1) / 2.0].iter().any(|e| e.abs() <= near) {
                d.0 = 0.0;
            }
        }
        // What only moved did so at both ends. Otherwise the end that stayed is the one it is aligned to.
        let ends = [q.ends.0 - p.ends.0, q.ends.1 - p.ends.1];
        if i.field {
            d.0 = ends[0];
        } else if !lines && ends.iter().any(|e| (e - d.0).abs() > 0.4) {
            d.0 = if ends[1].abs() < ends[0].abs() { ends[1] } else { ends[0] };
        }
        if d.0.abs() > near || d.1.abs() > near {
            self.moved(d, i);
            self.bad.push(x);
        }
        // Hayai's letters carry up to 3 % more than Chromium's.
        let strong = q.mass / p.mass;
        let room = if letters < 5 { 0.14 } else { 0.07 };
        if !i.moving && (wide - 1.0).abs() < 0.08 && !i.field && !other && (strong > 1.02 + room || strong < 1.0 - room) && far(p.behind, q.behind) < 12.0 {
            self.notes.add("text", 12.0, if strong > 1.0 { "bolder".into() } else { "lighter".into() }, format!("{} by {:.0} %{said}", called_at(i), (strong - 1.0).abs() * 100.0), i.rect);
            self.bad.push(x);
        }
        self.colors(x, &p, &q);
    }
}
