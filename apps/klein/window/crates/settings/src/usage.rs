//! Settings, Usage: every agent's plan as its provider reports it now, and the last 30 days of tokens from its own logs here.
//! Each piece shows the moment it was read: plans take less than a second, a month of logs a few.

use crate::ui::*;
use hayai::*;
use klein_app::{App, UsageRead};
use klein_kit::*;
use klein_look::{Type, icons, marks, motion, size, surface::stack, tokens, words};
use klein_model::{composer_extras::compact, js, shared::ipc::{PROVIDER_LABELS, provider_label}, time};
use klein_wire::{DailyActivity, LocalActivity, PlanUsage, PlanUsageState, ProviderId, UsageSpend, UsageWindow};
use std::{collections::HashMap, rc::Rc};

/// Days that are shown, today included. The service reads as many.
const DAYS: usize = 30;

fn ui() -> Type {
    Type::new(size::TEXT_UI, 20.0).body()
}
fn small() -> Type {
    // 1.45 of the size.
    Type::new(size::TEXT_META, 18.125).body()
}
fn said<M>(s: impl Prop<String, M>) -> El {
    // Hayai makes lines whole pixels high, and several of these would come out too high up.
    words(s, small()).color(|| tokens().muted).min_h(18.125)
}

/// Tokens the short way, on to billions: a month of cache reads easily gets there.
fn short(n: f64) -> String {
    if n < 999_950_000.0 { compact(js::round(n)) } else { format!("{}B", trimmed(&js::fixed(n / 1e9, 1))) }
}
/// "1.50" as "1.5", "2.00" as "2".
fn trimmed(s: &str) -> &str {
    if s.contains('.') { s.trim_end_matches('0').trim_end_matches('.') } else { s }
}
fn money(n: f64, currency: &str) -> String {
    if currency == "credits" {
        return format!("{} credits", trimmed(&js::fixed(n, 2)));
    }
    // As the en-US words of `Intl.NumberFormat`: the currencies it has a sign for, and the code of every other.
    let sign = match currency {
        "USD" => "$", "EUR" => "\u{20ac}", "GBP" => "\u{a3}", "JPY" => "\u{a5}", "INR" => "\u{20b9}", "CNY" => "CN\u{a5}", "KRW" => "\u{20a9}", "BRL" => "R$",
        "CAD" => "CA$", "AUD" => "A$", "MXN" => "MX$", "NZD" => "NZ$", "HKD" => "HK$", "ILS" => "\u{20aa}", "VND" => "\u{20ab}", "TWD" => "NT$",
        _ => "",
    };
    if sign.is_empty() && !(currency.len() == 3 && currency.bytes().all(|b| b.is_ascii_alphabetic())) {
        return format!("{} {currency}", js::fixed(n, 2));
    }
    let part = n.abs();
    let digits = if matches!(currency, "JPY" | "KRW" | "VND") { js::fixed(part, 0) } else {
        let d = js::fixed(part, if n > 0.0 && n < 1.0 { 3 } else { 2 });
        // A third digit only when there is one.
        if n > 0.0 && n < 1.0 && d.ends_with('0') { d[..d.len() - 1].to_string() } else { d }
    };
    let (whole, rest) = digits.split_once('.').map_or((digits.as_str(), None), |(a, b)| (a, Some(b)));
    let whole = js::grouped(whole.parse().unwrap_or(0.0));
    let number = rest.map_or(whole.clone(), |r| format!("{whole}.{r}"));
    format!("{}{}{number}", if n < 0.0 { "-" } else { "" }, if sign.is_empty() { format!("{}\u{a0}", currency.to_uppercase()) } else { sign.into() })
}
fn resets(at: Option<f64>, now: f64) -> Option<String> {
    let minutes = js::round((at? - now) / 60_000.0);
    if !minutes.is_finite() || minutes < 0.0 {
        return None;
    }
    if minutes < 60.0 {
        return Some(format!("resets in {}m", minutes.max(1.0)));
    }
    let hours = js::round(minutes / 60.0);
    Some(if hours < 48.0 { format!("resets in {hours}h") } else { format!("resets {}", time::month_day(&time::local(at?))) })
}
fn updated(at: f64, now: f64) -> String {
    let minutes = ((now - at) / 60_000.0).floor();
    if minutes < 1.0 {
        "Updated just now".into()
    } else if minutes < 60.0 {
        format!("Updated {minutes}m ago")
    } else {
        format!("Updated {}", time::clock(&time::local(at)))
    }
}
fn all_of(d: &DailyActivity) -> f64 {
    d.input + d.output + d.cache_read + d.cache_write
}
/// The days that are shown, the oldest first: what the logs call each, and what people do.
fn days(now: f64) -> Vec<(String, String)> {
    let today = time::local(now).date();
    (0..DAYS as i32).rev().map(|back| {
        let d = time::days_after(today, -back);
        (d.to_string(), time::month_day(&time::local(time::midnight(d, &time::zone()) + 43_200_000.0)))
    }).collect()
}

pub fn page(app: App) -> El {
    app.load_usage();
    let status = move || if app.usage_loading.get() { "Checking\u{2026}".into() } else { app.usage_at.get().map_or(String::new(), |at| updated(at, app.now.get().max(at))) };
    let known = move |p: &ProviderId| app.usage.with(|u| u.get(p.as_str()).cloned().unwrap_or_default());
    // Agents that are not installed and were never used go in a line at the end.
    let missing = memo(move || PROVIDER_LABELS.iter().filter(|p| { let k = known(&p.0); k.installed == Some(false) && k.activity == Some(None) }).map(|p| p.0.clone()).collect::<Vec<_>>());
    let shown = memo(move || missing.with(|m| PROVIDER_LABELS.iter().filter(|p| !m.contains(&p.0)).map(|p| p.0.clone()).collect::<Vec<_>>()));
    let cards = col().gap(40.0);
    cards.each(shown, |p| p.as_str().to_string(), move |p| { let p = p.peek(); card(app, p.clone(), memo(move || known(&p))) });
    let refresh = IconButton::painted("Refresh usage", move |ink| turning(icons::REFRESH_CW, move || app.usage_loading.get(), ink)).tip("Refresh").disabled(app.usage_loading).on_click(move || app.load_usage()).el();
    let intro = row().wrap().align(Align::Center).grow().min_w(0.0).children([
        words("Provider limits and local token counts.\u{a0}", Type::UI.line(20.0)).color(|| tokens().muted),
        Button::new("Manage accounts").variant(Variant::Link).on_click(move || app.open_accounts(None)).el(),
    ]);
    let none = memo(move || shown.with(Vec::is_empty));
    col().children([
        row().align(Align::Center).gap(8.0).children([intro, words(status, note_type().tabular()).color(|| tokens().muted).one_line().live(Say::Polite), refresh]),
        when(move || app.usage_error.with(Option::is_some), move || col().pad_each(0.0, 24.0, 0.0, 0.0).child(words(move || format!("Couldn\u{2019}t read usage. {}", app.usage_error.get().unwrap_or_default()), ui()).color(|| tokens().amber).role(Role::Alert))),
        when(move || none.get(), || col().pad_each(0.0, 24.0, 0.0, 0.0).child(said("No coding agents found on this computer."))),
        when(move || !none.get(), move || col().pad_each(0.0, 24.0, 0.0, 0.0).child(cards)),
        when(move || missing.with(|m| !m.is_empty()), move || col().pad_each(0.0, 40.0, 0.0, 0.0).child(said(move || format!("Not installed: {}.", missing.with(|m| m.iter().map(provider_label).collect::<Vec<_>>().join(", ")))))),
    ])
}

fn plan_note(s: &PlanUsageState) -> Option<&'static str> {
    match s {
        PlanUsageState::SignedOut => Some("Signed out"),
        PlanUsageState::Error => Some("Couldn't read the plan"),
        _ => None,
    }
}

fn card(app: App, p: ProviderId, state: Signal<UsageRead>) -> El {
    let label = provider_label(&p).to_string();
    let plan = move |f: fn(&PlanUsage) -> Option<String>| state.with(|s| s.plan.as_ref().and_then(f));
    let name = label.clone();
    let head = row().align(Align::Baseline).gap(10.0).pad_each(0.0, 0.0, 0.0, 11.0).children([
        marks::provider_brand(p.as_str()).and_then(|b| marks::brand_icon(b, 16.0)).unwrap_or_else(col).color(|| tokens().foreground).shrink(0.0).align_self(Align::Center),
        klein_look::found::title(words(name, Type::new(size::TEXT_TITLE, 20.0).weight(size::MEDIUM).tracking(-0.005)).color(|| tokens().foreground).role(Role::Heading)),
    ]);
    let badge = memo(move || plan(|p| p.plan.clone()));
    let note = memo(move || state.with(|s| s.plan.as_ref().and_then(|p| plan_note(&p.state)).map(String::from)));
    let failed = memo(move || state.with(|s| s.plan.as_ref().is_some_and(|p| p.state == PlanUsageState::Error)));
    head.children([
        when(move || badge.with(Option::is_some), move || words(move || badge.get().unwrap_or_default(), ui()).color(|| tokens().muted)),
        col().grow(),
        when(move || note.with(Option::is_some), move || words(move || note.get().unwrap_or_default(), note_type()).color(move || if failed.get() { tokens().amber } else { tokens().muted })),
    ]).child(col().click_through().pin(Some(0.0), None, Some(0.0), Some(0.0)).h(1.0).bg(|| tokens().hairline));

    let busy = memo(move || state.with(|s| s.plan.is_none() || s.activity.is_none()));
    let (body, daily) = (col(), signal(false));
    let of = p.clone();
    let today = memo(move || js::round(time::midnight(time::local(app.now.get()).date(), &time::zone())) as i64);
    body.dynamic(move || {
        // All of it again with each answer and each day. There are only a few.
        let (s, today) = (state.get(), today.get());
        let mut parts: Vec<El> = vec![];
        if s.accounts.as_ref().is_some_and(|a| a.len() > 1) {
            parts.push(words("Default account", small().weight(size::MEDIUM)).color(|| tokens().muted));
        }
        if s.plan.is_none() && s.installed != Some(false) {
            parts.push(col().gap(16.0).semantics(|s| s.hidden = true).children([pulse(10.0, 4.0), pulse(10.0, 4.0)]));
        }
        let meters = s.plan.as_ref().filter(|p| !p.windows.is_empty() || !p.spend.is_empty());
        if let Some(plan) = meters {
            parts.push(col().gap(16.0).children(limits(app, plan)).children(plan.message.clone().map(said)));
        }
        let mut notes: Vec<String> = vec![];
        if meters.is_none() {
            notes.extend(s.plan.as_ref().and_then(|p| p.message.clone()));
        }
        if s.activity == Some(None) && s.installed == Some(true) {
            notes.push(if of == ProviderId::Cursor { "Cursor Agent keeps no token counts on this computer.".into() } else { format!("No {} sessions in the last {DAYS} days.", provider_label(&of)) });
        }
        if !notes.is_empty() {
            parts.push(col().gap(16.0).children(notes.into_iter().map(said)));
        }
        for a in s.accounts.iter().flatten().filter(|a| a.account.id != "default") {
            let detail = format!("{}{}", a.plan.plan.clone().unwrap_or_default(), if a.account.enabled { "" } else { " \u{b7} Disabled" });
            parts.push(col().gap(16.0).role(Role::Group).label(format!("{}: {}", provider_label(&of), a.account.name)).children([
                row().align(Align::Center).justify(Justify::Between).gap(12.0).pad_each(0.0, 0.0, 0.0, 8.0).children([words(a.account.name.clone(), ui().weight(size::MEDIUM)).color(|| tokens().foreground), facts(detail, ui(), || tokens().muted)]),
            ]).children(limits(app, &a.plan)).children(plan_note(&a.plan.state).map(said)).children(a.plan.message.clone().map(said)));
        }
        match &s.activity {
            None => parts.push(col().gap(16.0).children([activity_head("Reading logs\u{2026}".into(), true), pulse(92.0, size::RADIUS_SM)])),
            Some(Some(a)) => parts.push(activity(a, today as f64, daily)),
            Some(None) => (),
        }
        parts.into_iter().enumerate().map(|(i, e)| col().pad_each(0.0, if i == 0 { 16.0 } else { 24.0 }, 0.0, 0.0).child(e)).collect()
    });
    let e = col().role(Role::Group).label(label).semantics(|_| ()).children([head, body]);
    effect(move || {
        let busy = busy.get();
        e.semantics(|s| s.busy = busy);
    });
    found_behind(e)
}

/// What is still to come, breathing.
fn pulse(high: f32, radius: f32) -> El {
    let t = ambient::clock(|| true);
    col().h(high).radius(radius).bg(|| tokens().faint).semantics(|s| s.hidden = true).opacity(move || if reduced_motion() { 1.0 } else {
        0.725 + 0.275 * (t.get() / 1.4 * std::f64::consts::TAU).cos() as f32
    })
}

fn limits(app: App, plan: &PlanUsage) -> Vec<El> {
    plan.windows.iter().map(|w| window(app, w)).chain(plan.spend.iter().map(spend)).collect()
}
fn window(app: App, w: &UsageWindow) -> El {
    let at = w.resets_at;
    meter(&w.label, format!("{}%", js::round(w.used_percent)), Some(w.used_percent), memo(move || resets(at, app.now.get())))
}
fn spend(s: &UsageSpend) -> El {
    let currency = s.currency.as_deref().unwrap_or("USD");
    match s.limit.filter(|l| *l > 0.0 && s.balance != Some(true)) {
        Some(l) => meter(&s.label, format!("{} of {}", money(s.used, currency), money(l, currency)), Some(s.used / l * 100.0), signal(None)),
        None => meter(&s.label, money(s.used, currency), None, signal(None)),
    }
}
/// How much of something is used. The same scale as the composer's: amber past 70%, rose past 90%.
fn meter(label: &str, value: String, percent: Option<f64>, detail: Signal<Option<String>>) -> El {
    let own = value.clone();
    let text = move || detail.with(|d| d.as_ref().map_or_else(|| own.clone(), |d| format!("{own}, {d}")));
    let line = row().align(Align::Baseline).justify(Justify::Between).gap(12.0).children([words(label.to_string(), ui()).color(|| tokens().foreground), row().gap(10.0).children([words(value, ui().tabular()).color(|| tokens().foreground).one_line()])
        .child(words(move || detail.get().unwrap_or_default(), ui().tabular()).color(|| tokens().muted).one_line().visible(move || detail.with(Option::is_some)))]);
    col().child(line).children(percent.map(|p| {
        let level = if p > 90.0 { Usage::High } else if p > 70.0 { Usage::Mid } else { Usage::Low };
        col().pad_each(0.0, 8.0, 0.0, 0.0).child(usage_bar((p / 100.0) as f32, level, 4.0).bg(|| tokens().selected).label(label).value(text))
    }))
}

fn activity_head(value: String, quiet: bool) -> El {
    row().align(Align::Baseline).justify(Justify::Between).gap(12.0).children([
        words(format!("Last {DAYS} days on this computer"), ui()).color(|| tokens().foreground),
        if quiet { words(value, ui()).color(|| tokens().muted) } else {
            let mut parts = value.split(" \u{b7} ").map(String::from).collect::<Vec<_>>().into_iter();
            row().gap(10.0).children(parts.next().map(|first| words(first, ui().tabular()).color(|| tokens().foreground).one_line())).children(parts.map(|d| words(d, ui().tabular()).color(|| tokens().muted).one_line()))
        },
    ])
}
fn activity(a: &LocalActivity, now: f64, open: Signal<bool>) -> El {
    let sum = |f: fn(&DailyActivity) -> f64| a.days.iter().map(f).sum::<f64>();
    let cost = if a.has_cost { sum(|d| d.cost_usd.unwrap_or(0.0)) } else { 0.0 };
    let sessions = count(a.sessions, "session", "sessions");
    let value = format!("{} tokens \u{b7} {sessions}{}", short(sum(all_of)), if cost > 0.0 { format!(" \u{b7} {}", money(cost, "USD")) } else { String::new() });
    let parts = [("Input", sum(|d| d.input)), ("Output", sum(|d| d.output)), ("Cache read", sum(|d| d.cache_read)), ("Cache write", sum(|d| d.cache_write))];
    let breakdown = row().wrap().gap_xy(24.0, 4.0).children(parts.into_iter().filter(|p| p.1 > 0.0).map(|(name, n)| {
        row().gap(6.0).children([words(name, note_type()).color(|| tokens().muted), words(short(n), note_type().tabular()).color(|| tokens().foreground)])
    }));
    col().gap(10.0).children([activity_head(value, false), chart(a, now, open), breakdown])
}

/// A bar for each day. The one under the pointer says what it was.
fn chart(a: &LocalActivity, now: f64, open: Signal<bool>) -> El {
    let days = Rc::new(days(now));
    let by: HashMap<&str, &DailyActivity> = a.days.iter().map(|d| (d.day.as_str(), d)).collect();
    let all: Rc<Vec<Option<DailyActivity>>> = Rc::new(days.iter().map(|d| by.get(d.0.as_str()).map(|d| (*d).clone())).collect());
    let most = a.days.iter().map(all_of).fold(1.0, f64::max);
    let at = signal(None::<usize>);
    let plot = row().h(72.0).role(Role::Image).label(format!("Tokens per day over the last {DAYS} days")).describe(format!("{} to Today", days[0].1));
    plot.on_hover(move |over| if !over { at.set(None) });
    for (i, d) in all.iter().enumerate() {
        let total = d.as_ref().map_or(0.0, all_of);
        let (empty, on) = (total == 0.0, move || at.get() == Some(i));
        let bar = if empty { col().h(2.0) } else { col().h((total / most * 72.0).max(3.0) as f32) };
        bar.radius_each(2.0, 2.0, 0.0, 0.0).bg(move || {
            let t = tokens();
            match (empty, on()) {
                (false, true) => t.foreground,
                (false, false) => t.exact.foreground.mix(0.34, t.exact.shade).into(),
                (true, true) => t.border,
                (true, false) => t.selected,
            }
        });
        let c = col().grow().min_w(0.0).justify(Justify::End).pad(1.0, 0.0).child(bar);
        c.on_hover(move |over| if over { at.set(Some(i)) });
        plot.child(c);
    }
    let wide = plot.measured();
    let (d2, a2) = (days.clone(), all.clone());
    plot.child(col().click_through().pin(Some(0.0), Some(0.0), None, None).child_if(memo(move || at.get().is_some()), move || {
        let (days, all) = (d2.clone(), a2.clone());
        let tip = row().gap(8.0).pad(10.0, 6.0).radius(size::RADIUS_MD).bg(|| tokens().popover).shadows(|| stack(&tokens().popover_shadow)).click_through();
        tip.dynamic(move || {
            let Some(i) = at.get() else { return vec![] };
            let part = |s: String, quiet: bool| words(s, note_type().tabular()).color(move || if quiet { tokens().muted } else { tokens().foreground }).one_line();
            let mut out = vec![words(if i == DAYS - 1 { "Today".to_string() } else { days[i].1.clone() }, note_type().weight(size::MEDIUM)).color(|| tokens().foreground).one_line()];
            match &all[i] {
                Some(d) => {
                    out.push(part(format!("{} tokens", short(all_of(d))), false));
                    out.push(part(format!("{} out", short(d.output)), true));
                    out.extend(d.cost_usd.filter(|c| *c > 0.0).map(|c| part(money(c, "USD"), false)));
                }
                None => out.push(part("No use".into(), true)),
            }
            out
        });
        // Over its day, and never past the chart by more than half of 140 would reach.
        let own = tip.measured();
        let x = move || {
            let w = wide.get().0;
            ((at.get().unwrap_or(0) as f32 + 0.5) / DAYS as f32 * w).max(70.0).min((w - 70.0).max(70.0)) - own.get().0 / 2.0
        };
        col().click_through().pin(Some(0.0), None, None, None).offset(move || (x(), -6.0 - own.get().1)).child(tip)
    }));
    let axis = row().justify(Justify::Between).children([
        words(days[0].1.clone(), Type::new(size::TEXT_MICRO, 17.0).body()).color(|| tokens().muted), words("Today", Type::new(size::TEXT_MICRO, 17.0).body()).color(|| tokens().muted),
    ]);
    col().gap(4.0).children([plot, axis, daily(days, all, a.has_cost, open)])
}

/// The same as numbers, folded.
fn daily(days: Rc<Vec<(String, String)>>, all: Rc<Vec<Option<DailyActivity>>>, cost: bool, open: Signal<bool>) -> El {
    let head = row().align(Align::Center).pad(0.0, 6.0).radius(2.0);
    let (feel, off) = (head.focused_by_key(), head.hovered());
    let ink = fading(move || if off.get() { tokens().foreground } else { tokens().muted });
    let turn = motion::eased(move || if open.get() { 90.0 } else { 0.0 }, motion::FAST, motion::EASE);
    let arrow = path(Path::new().move_to(0.6, 0.6).line_to(3.5, 3.5).line_to(0.6, 6.4)).stroked(1.25, move || ink.get()).size(5.0, 7.0);
    head.focus_ring(false).on_click(move || open.update(|o| *o = !*o)).role(Role::Button).label("Daily token counts").expanded(open).cursor(Cursor::Hand);
    head.children([words("Daily token counts", note_type()).color(ink), row().pad_each(8.0, 0.0, 0.0, 0.0).child(arrow.rotate(turn))]);
    head.child(col().click_through().pin(Some(-4.0), Some(-4.0), Some(-4.0), Some(-4.0)).radius(6.0).border(2.0, move || if feel.get() { tokens().focus_ring } else { Color::CLEAR }));
    let body = move || {
        let mut names = vec!["Day", "Input", "Output", "Cache read", "Cache write", "Total"];
        if cost {
            names.push("Cost");
        }
        let cell = |s: String, first: bool, head: bool| words(s, note_type().tabular()).color(move || if head { tokens().muted } else { tokens().foreground }).text_align(if first { 0.0 } else { 1.0 }).one_line();
        let line = |cells: Vec<String>, head: bool, last: bool| {
            let r = row().role(Role::Row).children(cells.into_iter().enumerate().map(|(i, s)| col().grow().shrink(1.0).w(0.0).min_w(72.0).pad(6.0, 6.0).role(if head { Role::ColumnHeader } else { Role::Cell }).child(cell(s, i == 0, head))));
            if !last {
                r.child(col().click_through().pin(Some(0.0), None, Some(0.0), Some(0.0)).h(1.0).bg(|| tokens().hairline));
            }
            r
        };
        let top = line(names.into_iter().map(String::from).collect(), true, false).bg(|| tokens().popover).shrink(0.0);
        let rows = col();
        for (i, (day, d)) in days.iter().zip(all.iter()).rev().enumerate() {
            let d = d.clone().unwrap_or_default();
            let mut cells = vec![day.1.clone()];
            cells.extend([d.input, d.output, d.cache_read, d.cache_write, all_of(&d)].map(js::grouped));
            if cost {
                cells.push(money(d.cost_usd.unwrap_or(0.0), "USD"));
            }
            rows.child(line(cells, false, i == DAYS - 1));
        }
        let s = scroller(rows, Bar::LIST);
        s.view.focusable().role(Role::Group).label("Daily usage");
        col().role(Role::Table).label(format!("Last {DAYS} days on this computer")).children([top, s.el.h(224.0)])
    };
    col().align(Align::Stretch).children([row().child(head), col().visible(open).child_if(open, body)])
}
