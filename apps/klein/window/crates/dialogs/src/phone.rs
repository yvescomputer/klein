//! Pairs a phone by a code to scan, or another computer by one to type. Both go through Tailscale.

use crate::{Parts, common::*, qr};
use hayai::*;
use klein_app::{App, MobileDialog};
use klein_kit::{ambient, Appearance, Button, ConfirmDialog, CopyButton, Dialog, Segment, Size, Variant, dialog_body, dialog_error, dialog_head, disclosure, segmented, spinner};
use klein_look::{Type, Typed, icons, size, tokens, words};
use klein_model::time::now;
use klein_wire::MobilePairing;
use std::{rc::Rc, time::Duration};

const REVOKED: &str = "All devices disconnected. Pair again using the new codes.";
const SMALL: Type = Type::META.line(18.0);
const FACT: Type = Type::META.line(20.0);

pub fn watch(app: App, parts: Parts) {
    follow(app, move || app.mobile_open.get(), move || app.mobile_open.set(None), move |first, done| {
        let parts = parts.clone();
        Dialog::new("Remote Access").width(420.0).bare().on_close(move || done()).open(move |close| {
            let p = Phone::new(app, first == MobileDialog::Revoke);
            dialog(&p, close.act(), &parts)
        })
    });
}

/// The host in an address such as "wss://100.64.0.7:4747/ws".
fn host(url: &str) -> &str {
    let rest = url.split_once("://").map_or(url, |u| u.1);
    let rest = rest.split(['/', '?', '#']).next().unwrap_or(rest);
    if rest.starts_with('[') { rest.split_inclusive(']').next().unwrap_or(rest) } else { rest.split(':').next().unwrap_or(rest) }
}

fn remaining(until: f64, now: f64) -> String {
    let s = ((until - now) / 1000.0).floor().max(0.0) as u64;
    match (s / 60, s % 60) {
        (0, 0) => "Expired".into(),
        (0, s) => format!("{s}s"),
        (m, s) => format!("{m}m {s:02}s"),
    }
}

#[derive(Clone, Copy, PartialEq)]
enum With {
    Phone,
    Computer,
}

#[derive(Clone, Copy)]
struct Phone {
    app: App,
    pairing: Signal<Option<MobilePairing>>,
    error: Signal<Option<String>>,
    busy: Signal<bool>,
    notice: Signal<Option<&'static str>>,
    off: Signal<bool>,
    /// Only the last attempt counts.
    attempt: Signal<u32>,
    clock: Signal<f64>,
    /// What is asked again after a failure.
    revokes: Signal<bool>,
    there: Signal<Rc<dyn Fn() -> bool>>,
}

impl Phone {
    fn new(app: App, revoke: bool) -> Phone {
        let p = Phone { app, pairing: signal(None), error: signal(None), busy: signal(false), notice: signal(None), off: signal(false), attempt: signal(0), clock: signal(now()), revokes: signal(revoke), there: signal(Rc::new(here())) };
        p.load();
        // It was left on and waited for Tailscale, and now that is up.
        let running = memo(move || app.mobile_status.with(|s| s.running));
        effect(move || if running.get() {
            untrack(|| if p.pairing.with(Option::is_none) && (p.error.with(Option::is_some) || p.off.get()) {
                if p.off.get() {
                    p.notice.set(Some(REVOKED));
                }
                p.start();
            });
        });
        // It has moved to other addresses since these codes were made.
        let stale = memo(move || p.pairing.with(|p| p.as_ref().is_some_and(|p| app.mobile_status.with(|s| s.hosts.as_ref().is_some_and(|h| *h != p.routes.iter().map(|r| host(&r.url).to_string()).collect::<Vec<_>>())))));
        let there = here();
        effect(move || if stale.get() {
            let there = there.clone();
            app.connect_mobile().then(move |r| if let Ok(next) = r && there() { p.show(next) });
        });
        p
    }
    fn show(self, next: MobilePairing) {
        self.pairing.set(Some(next));
        self.clock.set(now());
    }
    fn start(self) {
        self.off.set(false);
        self.revokes.set(false);
        self.load();
    }
    fn load(self) {
        let (mine, revoke) = (self.attempt.peek() + 1, self.revokes.peek());
        self.attempt.set(mine);
        self.error.set(None);
        let there = self.there.peek();
        let take = move |r: Result<Option<MobilePairing>, String>| {
            if !there() || self.attempt.peek() != mine {
                return;
            }
            match r {
                Ok(next) => {
                    if revoke {
                        self.notice.set(next.is_some().then_some(REVOKED));
                    }
                    self.off.set(next.is_none());
                    self.pairing.set(next);
                    self.clock.set(now());
                }
                Err(e) => self.error.set(Some(e)),
            }
        };
        if revoke { self.app.revoke_mobile_devices().then(take) } else { self.app.connect_mobile().then(move |r| take(r.map(Some))) }
    }
    fn revoke(self) {
        self.busy.set(true);
        self.error.set(None);
        let there = self.there.peek();
        self.app.revoke_mobile_devices().then(move |r| if there() {
            match r {
                Ok(next) => {
                    if next.is_some() {
                        self.pairing.set(next);
                    }
                    self.notice.set(Some(REVOKED));
                }
                Err(e) => {
                    self.error.set(Some(e));
                    self.notice.set(None);
                }
            }
            self.busy.set(false);
        });
    }
    fn stop(self, close: impl Fn() + 'static) {
        self.busy.set(true);
        let there = self.there.peek();
        self.app.turn_off_mobile().then(move |r| match r {
            _ if !there() => {}
            Ok(()) => close(),
            Err(e) => {
                self.error.set(Some(e));
                self.busy.set(false);
            }
        });
    }
}

fn dialog(p: &Phone, close: impl Fn() + Clone + 'static, parts: &Parts) -> El {
    let p = *p;
    let Phone { app, pairing, error, notice, off, .. } = p;
    let status = app.mobile_status;
    let quiet = |s: &str| words(s.to_string(), Type::META).color(|| tokens().muted).one_line().shrink(0.0);
    let waiting = memo(move || status.with(|s| s.waiting.is_some()));

    let wrong = move || {
        let tailscale = memo(move || error.with(|e| e.as_ref().is_some_and(|e| e.to_lowercase().contains("tailscale"))));
        col().children([
            dialog_error(move || error.get().unwrap_or_default()),
            col().child_if(tailscale, || words("Install and sign in to Tailscale on both devices.", SMALL).color(|| tokens().muted).pad_each(0.0, 8.0, 0.0, 0.0)),
        ])
    };
    let starting = || row().align(Align::Center).gap(8.0).pad_each(0.0, 8.0, 0.0, 24.0).role(Role::Status).children([spinner(16.0).color(|| tokens().muted), words("Starting Tailscale remote server\u{2026}", Type::UI).color(|| tokens().muted)]);
    let is_off = move || dialog_body(move || format!("Previously paired devices must pair again. {}", if waiting.get() { "Waiting for Tailscale\u{2026}" } else { "Turn on Remote Access to pair a device." }));

    let shown = memo(move || pairing.with(|p| p.as_ref().is_some_and(|p| !p.routes.is_empty())));
    let parts = parts.clone();
    // Each part has the gap of 12 over it, so that what is not there leaves none.
    let over = |e: El| col().shrink(0.0).pad_each(0.0, 12.0, 0.0, 0.0).child(e);
    let body = col().children([
        col().child_if(memo(move || error.with(Option::is_some)), move || over(wrong())),
        col().child_if(memo(move || error.with(Option::is_none) && pairing.with(Option::is_none) && !off.get()), move || over(starting())),
        col().child_if(off, move || over(is_off())),
        col().child_if(shown, move || paired(p, &parts)),
        col().child_if(memo(move || shown.get() && notice.with(Option::is_some)), move || over(words(move || notice.get().unwrap_or_default().to_string(), SMALL).color(|| tokens().muted).role(Role::Status).live(Say::Polite))),
    ]);

    #[derive(Clone, Copy, PartialEq, Eq, Hash)]
    enum Foot {
        Failed(bool),
        Waits,
        Off,
        On,
    }
    let foot = memo(move || {
        if error.with(Option::is_some) && pairing.with(Option::is_none) { Foot::Failed(waiting.get()) } else if !off.get() { Foot::On } else if waiting.get() { Foot::Waits } else { Foot::Off }
    });
    let shut = close.clone();
    let foot = row().swap(foot, move |f: Foot| {
        let stop = || {
            let shut = shut.clone();
            Button::new("Turn off remote").disabled(p.busy).on_click(move || p.stop(shut.clone())).el()
        };
        let whole = row().grow().align(Align::Center).justify(Justify::End).gap(8.0);
        match f {
            Foot::Failed(waits) => whole.children(waits.then(stop)).child(Button::new("Try again").variant(Variant::Primary).autofocus(true).disabled(p.busy).on_click(move || p.load()).el()),
            Foot::Waits => whole.child(stop()).child(Button::new("Close").variant(Variant::Primary).autofocus(true).on_click(shut.clone()).el()),
            Foot::Off => whole.child(Button::new("Close").on_click(shut.clone()).el()).child(Button::new("Start remote server").variant(Variant::Primary).autofocus(true).on_click(move || {
                p.notice.set(None);
                p.start();
            }).el()),
            Foot::On => whole.child(row().grow().child(Button::new("Revoke all devices").variant(Variant::DangerGhost).disabled(move || p.busy.get() || pairing.with(Option::is_none)).on_click(move || {
                let closed = app.counted();
                ConfirmDialog::new("Revoke paired devices?", "All devices will disconnect and need to pair again.", "Revoke", move || p.revoke()).danger().on_close(closed).open();
            }).el())).child(stop()),
        }
    });
    // All of it scrolls in a low window, its head and buttons too. Every part of the body has its gap over it.
    let all = col().children([
        dialog_head("Remote Access", Some(icons::SHIELD_CHECK), [row().pad_each(0.0, 0.0, 8.0, 0.0).child(quiet("Tailscale"))], signal(true), close),
        body,
        foot.pad_each(0.0, 20.0, 0.0, 0.0),
    ]);
    scrolling(all, 20.0, 20.0, 20.0).0
}

fn paired(p: Phone, parts: &Parts) -> El {
    let Phone { app, pairing, clock, .. } = p;
    let status = app.mobile_status;
    let of = move |f: fn(&MobilePairing) -> String| move || pairing.with(|p| p.as_ref().map(f).unwrap_or_default());
    let payload = of(|p| p.routes.first().map(|r| r.payload.clone()).unwrap_or_default());
    let token = of(|p| p.token.clone());
    let with = signal(With::Phone);
    let hint = |before: &'static str, strong: &'static str, after: &'static str| rich(move || Rich::new().text(before).bold(strong).text(after)).typed(SMALL).color(|| tokens().muted);

    let moved = memo(move || status.with(|s| s.port_moved.as_ref().map(|m| (m.saved as u32, m.port as u32))));
    let moved = col().swap(moved, |m: Option<(u32, u32)>| m.map_or_else(nothing, |(saved, port)| {
        let serve = SpanStyle { font: Some(Type::MICRO.mono().style(Color::CLEAR).font), size: Some(size::TEXT_MICRO), ..Default::default() };
        rich(move || Rich::new().text(&format!("Port {saved} is in use (is ")).with(serve.clone(), |r| r.text("klein serve"))
            .text(&format!(" running?), so previously paired devices can't reach this computer on it. Free the port and restart Remote Access, or pair again on port {port}."))).typed(SMALL)
            .color(|| tokens().amber).selectable().role(Role::Alert).pad_each(0.0, 12.0, 0.0, 0.0)
    }));

    let scan = move || col().gap(16.0).pad_each(0.0, 16.0, 0.0, 0.0).children([code(memo(payload)), hint("Open ", "Klein for iOS", " with Tailscale on and scan this QR code.")]);
    let typed = move || {
        let pair = move || pairing.with(|p| p.as_ref().and_then(|p| p.pair_code.clone())).unwrap_or_default();
        let over = memo(move || clock.get() >= pair().expires_at);
        let again = signal(false);
        // It counts down while it is shown.
        every(Duration::from_secs(1), move || clock.set(now()));
        let digits = Type { tracking: 0.06, ..Type::new(28.0, 40.0).weight(size::MEDIUM).tabular() };
        let code = rich(move || {
            let (struck, color) = (over.get(), if over.get() { tokens().muted } else { tokens().foreground });
            Rich::new().with(SpanStyle { color: Some(color.into()), strike: struck, ..Default::default() }, |r| r.text(&pair().code))
        }).typed(digits).selectable();
        let mine = here();
        let refresh = move || {
            again.set(true);
            p.error.set(None);
            let (there, mine) = (p.there.peek(), mine.clone());
            app.refresh_mobile_pair_code().then(move |r| if there() {
                match r {
                    Ok(next) => p.show(next),
                    Err(e) => p.error.set(Some(e)),
                }
                if mine() {
                    again.set(false);
                }
            });
        };
        col().align(Align::Start).gap(4.0).pad_each(0.0, 16.0, 0.0, 4.0).children([
            words("Pairing code", SMALL).color(|| tokens().muted),
            code,
            words(move || if over.get() { "Code expired \u{2014} generate a new one".to_string() } else { format!("Valid for {}", remaining(pair().expires_at, clock.get())) }, SMALL).color(|| tokens().muted).role(Role::Status),
            row().gap(8.0).pad_each(0.0, 8.0, 0.0, 0.0).children([
                CopyButton::new("Copy code", move || Some(pair().code)).variant(Variant::Primary).appearance(Appearance::Both).el(),
                Button::new("New code").disabled(again).lead(move |ink| row().size(14.0, 14.0).swap(again, move |on: bool| if on { spinner_of(icons::REFRESH_CW).color(ink) } else { klein_look::icon(icons::REFRESH_CW, 14.0).color(ink) })).on_click(refresh).el(),
            ]),
            hint("Enter this code on the other computer under ", "Settings \u{2192} Machines \u{2192} Add computer", "."),
        ])
    };
    let has_code = memo(move || pairing.with(|p| p.as_ref().is_some_and(|p| p.pair_code.is_some())));
    let ways = segmented([Segment::new(With::Phone, "iPhone & iPad").icon(icons::SMARTPHONE), Segment::new(With::Computer, "PC & Mac").icon(icons::LAPTOP)], move || with.get(), false, move |v| with.set(v)).label("Pair device type");

    let devices = memo(move || status.with(|s| s.phones.unwrap_or_default() as u32));
    let connected = words(move || match devices.get() {
        0 => "No devices".to_string(),
        n => format!("{n} connected"),
    }, FACT).color(move || if devices.get() > 0 { tokens().green } else { tokens().muted }).role(Role::Status).live(Say::Polite);
    let key = |s: &'static str| words(s, FACT).color(|| tokens().muted).w(72.0).shrink(0.0);
    let address = of(|p| p.tailscale_ip.clone().unwrap_or_else(|| p.routes.first().map(|r| host(&r.url).to_string()).unwrap_or_default()));
    let strip = col().children([
        col().h(1.0).bg(|| tokens().hairline),
        row().align(Align::Center).justify(Justify::Between).pad_each(0.0, 12.0, 0.0, 0.0).children([row().align(Align::Center).gap(6.0).children([key("Tailscale"), words(address, FACT).color(|| tokens().foreground).selectable()]), connected]),
    ]);

    let (details, bare) = (signal(false), signal(false));
    effect(move || if !details.get() { bare.set(false) });
    let value = |s: El| s.color(|| tokens().foreground).selectable().shrink(1.0).min_w(0.0);
    let copy = |name: &'static str, text: Rc<dyn Fn() -> String>| CopyButton::new(name, move || Some(text())).size(Size::Sm).variant(Variant::Link).appearance(Appearance::Text).el();
    let line = |name: &'static str, rest: Vec<El>| row().align(Align::Center).gap(8.0).child(key(name)).children(rest);
    let fingerprint = memo(of(|p| p.fingerprint.as_ref().map(|f| f.chars().collect::<Vec<_>>().chunks(4).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join(" ")).unwrap_or_default()));
    let facts = col().gap(4.0).pad(2.0, 2.0).children([
        line("Server", vec![value(words(of(|p| p.routes.first().map(|r| r.url.clone()).unwrap_or_default()), FACT))]),
        line("Token", vec![
            value(words(move || { let t = token(); if bare.get() { t } else { format!("{}{}", t.chars().take(4).collect::<String>(), "\u{2022}".repeat(12)) } }, FACT)).grow(),
            row().gap(12.0).shrink(0.0).children([
                Button::new(move || if bare.get() { "Hide".to_string() } else { "Show".into() }).size(Size::Sm).variant(Variant::Link).name(move || if bare.get() { "Hide token".to_string() } else { "Show token".into() }).expanded(bare).on_click(move || bare.update(|b| *b = !*b)).el(),
                copy("Copy token", Rc::new(token)),
            ]),
        ]),
        col().child_if(memo(move || !fingerprint.with(String::is_empty)), move || row().gap(8.0).children([words("Certificate", FACT).color(|| tokens().muted).w(72.0).shrink(0.0), words(fingerprint, FACT).color(|| tokens().foreground).selectable().shrink(1.0).min_w(0.0)])),
        line("Direct link", vec![row().grow().justify(Justify::End).child(copy("Copy klein:// link", Rc::new(payload)))]),
    ]);
    let apart = |e: El| e.pad_each(0.0, 12.0, 0.0, 0.0);
    col().pad_each(0.0, 12.0, 0.0, 0.0).children([
        row().justify(Justify::Center).child(ways),
        moved,
        col().child_if(memo(move || with.get() == With::Phone), scan),
        col().child_if(memo(move || with.get() == With::Computer && has_code.get()), typed),
        col().children((parts.paired_access)(app)),
        apart(col().child(strip)),
        apart(col().child(disclosure("Connection details", None::<String>, details, facts))),
    ])
}

/// An icon that turns like the wheel.
fn spinner_of(i: icons::Icon) -> El {
    let clock = ambient::clock(|| true);
    klein_look::icon(i, 14.0).rotate(move || ((clock.get() / 0.9).fract() * 360.0) as f32)
}

/// The code, black on white in every theme, or a phone may not find it.
fn code(payload: Signal<String>) -> El {
    let window = window_size(this_window());
    let side = memo(move || if window.get().1 <= 640.0 { 152.0 } else { 200.0 });
    let draw = canvas(move |p| {
        let Some(c) = payload.with(|s| qr::encode(s)) else { return };
        // One module is free around it, and the white box has more.
        let one = p.w() / (c.size + 2) as f32;
        let mut dark = Path::new();
        for y in 0..c.size {
            let mut x = 0;
            while x < c.size {
                let from = x;
                while x < c.size && c.dark(x, y) {
                    x += 1;
                }
                if x > from {
                    let (l, t, r, b) = ((from + 1) as f32 * one, (y + 1) as f32 * one, (x + 1) as f32 * one, (y + 2) as f32 * one);
                    dark = dark.move_to(l, t).line_to(r, t).line_to(r, b).line_to(l, b).close();
                }
                x += 1;
            }
        }
        p.fill(&dark, rgb(0x0B0B0B));
    });
    effect(move || _ = draw.size(side.get(), side.get()));
    row().justify(Justify::Center).child(col().pad(12.0, 12.0).radius(size::RADIUS_LG).bg(|| rgb(0xFFFFFF)).child(draw).role(Role::Image).label("Pairing QR code. A direct link is available under connection details."))
}
