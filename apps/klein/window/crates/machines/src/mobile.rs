//! Remote Access over Tailscale: a QR code for Klein on an iPhone or iPad, and a short code to type on another computer.

use crate::{access::{Access, Place, paired_rows}, common::*, servers::turning};
use hayai::*;
use klein_app::{App, MobileDialog};
use klein_kit::*;
use klein_look::{Type, icons, size, tokens, words};
use klein_model::time;
use klein_wire::*;
use qrcodegen::{Mask, QrCode, QrCodeEcc, QrSegment, Version};
use std::time::Duration;

const REVOKED: &str = "All devices disconnected. Pair again using the new codes.";

fn host(url: &str) -> String {
    url::Url::parse(url).ok().and_then(|u| u.host_str().map(String::from)).unwrap_or_default()
}

/// On, but devices likely can't get in: waiting for Tailscale, or on a port they don't know.
pub fn mobile_attention(status: &MobileStatus) -> bool {
    status.waiting.is_some() || status.port_moved.is_some()
}
/// Remote access in one line, for the menu of computers.
pub fn mobile_status_text(status: &MobileStatus) -> String {
    if !status.running {
        return format!("Waiting for Tailscale: {}", status.waiting.as_deref().unwrap_or("not listening yet"));
    }
    if let Some(moved) = &status.port_moved {
        return format!("Port {} is in use, so paired devices can't connect. Click for details.", moved.saved);
    }
    let connected = match status.phones.unwrap_or(0.0) {
        0.0 => "No device connected".to_owned(),
        1.0 => "1 device connected".into(),
        n => format!("{n} devices connected"),
    };
    format!("On · {connected}{}", status.url.as_deref().filter(|u| !u.is_empty()).map(|u| format!(" ({u})")).unwrap_or_default())
}

fn remaining(until: f64, now: f64) -> String {
    let secs = ((until - now) / 1000.0).floor().max(0.0) as u64;
    match (secs / 60, secs % 60) {
        (0, 0) => "Expired".into(),
        (0, s) => format!("{s}s"),
        (m, s) => format!("{m}m {s:02}s"),
    }
}

/// The modules of the code as uqr sets them, with one of white around.
pub(crate) fn modules(text: &str) -> Option<Vec<Vec<bool>>> {
    let code = QrCode::encode_segments_advanced(&QrSegment::make_segments(text), QrCodeEcc::Low, Version::MIN, Version::MAX, None::<Mask>, false).ok()?;
    let n = code.size() + 2;
    Some((0..n).map(|y| (0..n).map(|x| code.get_module(x - 1, y - 1)).collect()).collect())
}
fn qr(payload: Signal<String>) -> El {
    let code = memo(move || payload.with(|p| modules(p)).unwrap_or_default());
    let high = window_size(this_window());
    let side = memo(move || if high.get().1 <= 640.0 { 152.0 } else { 200.0 });
    let drawn = canvas(move |p| code.with(|rows| {
        let (w, n) = (p.w(), rows.len() as f32);
        for (y, all) in rows.iter().enumerate() {
            // A run is one piece, so that no seams show between its modules.
            let mut x = 0;
            while x < all.len() {
                let run = all[x..].iter().take_while(|on| **on).count();
                if run > 0 {
                    p.rect(x as f32 * w / n, y as f32 * w / n, run as f32 * w / n, w / n, 0.0, rgb(0x0b0b0b));
                }
                x += run.max(1);
            }
        }
    }));
    effect(move || _ = drawn.size(side.get(), side.get()));
    row().justify(Justify::Center).pad(0.0, 4.0).child(
        col().pad(12.0, 12.0).radius(size::RADIUS_LG).bg(rgb(0xffffff)).role(Role::Image).label("Pairing QR code. A direct link is available under connection details.").child(drawn),
    )
}

#[derive(Clone, Copy)]
struct Mobile {
    app: App,
    pairing: Signal<Option<MobilePairing>>,
    error: Signal<Option<String>>,
    busy: Signal<bool>,
    refreshing: Signal<bool>,
    notice: Signal<Option<&'static str>>,
    off: Signal<bool>,
    action: Signal<MobileDialog>,
    attempt: Signal<u32>,
    now: Signal<f64>,
}
impl Mobile {
    fn status<R: Clone + PartialEq + 'static>(self, f: impl Fn(&MobileStatus) -> R + 'static) -> Signal<R> {
        memo(move || self.app.mobile_status.with(&f))
    }
    fn again(self) {
        self.attempt.update(|n| *n += 1);
    }
    fn load(self) {
        self.error.set(None);
        let (attempt, action) = (self.attempt.peek(), self.action.peek());
        let got = move |r: Result<Option<MobilePairing>, String>| {
            if self.attempt.peek() != attempt {
                return;
            }
            match r {
                Ok(got) => {
                    if action == MobileDialog::Revoke {
                        self.notice.set(got.is_some().then_some(REVOKED));
                    }
                    self.off.set(got.is_none());
                    self.now.set(time::now());
                    self.pairing.set(got);
                }
                Err(e) => self.error.set(Some(e)),
            }
        };
        match action {
            MobileDialog::Revoke => self.app.revoke_mobile_devices().then(got),
            MobileDialog::Start => self.app.connect_mobile().then(move |r| got(r.map(Some))),
        }
    }
    fn revoke(self) {
        self.busy.set(true);
        self.error.set(None);
        self.app.revoke_mobile_devices().then(move |r| {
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
    fn refresh(self) {
        self.refreshing.set(true);
        self.error.set(None);
        self.app.refresh_mobile_pair_code().then(move |r| {
            match r {
                Ok(next) => {
                    self.now.set(time::now());
                    self.pairing.set(Some(next));
                }
                Err(e) => self.error.set(Some(e)),
            }
            self.refreshing.set(false);
        });
    }
    fn stop(self, close: impl Fn() + 'static) {
        self.busy.set(true);
        self.app.turn_off_mobile().then(move |r| match r {
            Ok(()) => close(),
            Err(e) => {
                self.error.set(Some(e));
                self.busy.set(false);
            }
        });
    }
}

/// `first` is Revoke to go straight to new codes, which was confirmed elsewhere.
pub fn mobile_dialog(app: App, first: MobileDialog, closed: impl Fn() + 'static) -> Overlay {
    let done = modal(app);
    Dialog::new("Remote Access").compact().width(420.0).on_close(move || {
        done();
        closed();
    }).open(move |close| {
        let m = Mobile {
            app, pairing: signal(None), error: signal(None), busy: signal(false), refreshing: signal(false), notice: signal(None), off: signal(false), action: signal(first), attempt: signal(0),
            now: signal(time::now()),
        };
        effect(move || {
            m.attempt.get();
            untrack(|| m.load());
        });
        // Left on while waiting for Tailscale, and now it's up.
        let running = m.status(|s| s.running);
        effect(move || {
            if !running.get() {
                return;
            }
            untrack(|| {
                if m.pairing.peek().is_some() || (m.error.peek().is_none() && !m.off.peek()) {
                    return;
                }
                if m.off.peek() {
                    m.off.set(false);
                    m.notice.set(Some(REVOKED));
                }
                m.action.set(MobileDialog::Start);
                m.again();
            });
        });
        // Tailscale gave this computer another address: the codes point elsewhere.
        let stale = memo(move || {
            let hosts = app.mobile_status.with(|s| s.hosts.clone());
            m.pairing.with(|p| p.as_ref().zip(hosts).is_some_and(|(p, hosts)| p.routes.iter().map(|r| host(&r.url)).ne(hosts)))
        });
        effect(move || if stale.get() {
            app.connect_mobile().then(move |r| if let Ok(next) = r {
                m.now.set(time::now());
                m.pairing.set(Some(next));
            });
        });
        // The time a code is still good for.
        let coded = memo(move || m.pairing.with(|p| p.as_ref().is_some_and(|p| p.pair_code.is_some())));
        col().gap(12.0).children([
            dialog_head("Remote Access", Some(icons::SHIELD_CHECK), [words("Tailscale", Type::new(size::TEXT_META, 20.0)).color(muted).pad_each(0.0, 0.0, 8.0, 0.0)], signal(true), close.act()),
            body(m, coded),
            col().swap(memo(move || (m.error.with(Option::is_some) && m.pairing.with(Option::is_none), m.off.get(), app.mobile_status.with(|s| s.waiting.is_some()))), {
                let close = close.clone();
                move |(failed, off, waiting)| actions(m, failed, off, waiting, close.act())
            }),
        ])
    })
}

fn actions(m: Mobile, failed: bool, off: bool, waiting: bool, close: impl Fn() + Clone + 'static) -> El {
    let busy = m.busy;
    let shut = close.clone();
    let turn_off = || {
        let shut = shut.clone();
        Button::new("Turn off remote").disabled(busy).on_click(move || m.stop(shut.clone())).el()
    };
    if failed {
        let mut all = vec![];
        if waiting {
            all.push(turn_off());
        }
        all.push(Button::new("Try again").variant(Variant::Primary).autofocus(true).disabled(busy).on_click(move || m.again()).el());
        return dialog_actions(all);
    }
    if off && waiting {
        return dialog_actions([turn_off(), Button::new("Close").variant(Variant::Primary).autofocus(true).on_click(close).el()]);
    }
    if off {
        return dialog_actions([Button::new("Close").on_click(close).el(), Button::new("Start remote server").variant(Variant::Primary).autofocus(true).on_click(move || {
            m.action.set(MobileDialog::Start);
            m.off.set(false);
            m.notice.set(None);
            m.again();
        }).el()]);
    }
    let revoke = Button::new("Revoke all devices").variant(Variant::DangerGhost).disabled(move || busy.get() || m.pairing.with(Option::is_none)).on_click(move || {
        confirm(m.app, ConfirmDialog::new("Revoke paired devices?", "All devices will disconnect and need to pair again.", "Revoke", move || m.revoke()).danger(), || ());
    }).el();
    dialog_actions([revoke, col().grow(), turn_off()])
}

fn body(m: Mobile, coded: Signal<bool>) -> El {
    let all = col().gap(12.0);
    all.child_if(memo(move || m.error.with(Option::is_some)), move || {
        let why = move || m.error.get().unwrap_or_default();
        col().gap(8.0).child(dialog_error(why).selectable().focus_ring(false)).child_if(memo(move || why().to_lowercase().contains("tailscale")), || words("Install and sign in to Tailscale on both devices.", Type::META).color(muted))
    });
    all.child_if(memo(move || m.error.with(Option::is_none) && m.pairing.with(Option::is_none) && !m.off.get()), || {
        row().align(Align::Center).gap(8.0).pad_each(0.0, 8.0, 0.0, 24.0).role(Role::Status).children([spinner(16.0).color(muted), words("Starting Tailscale remote server…", Type::UI).color(muted)])
    });
    all.child_if(m.off, move || {
        let waiting = m.status(|s| s.waiting.is_some());
        dialog_body(move || format!("Previously paired devices must pair again. {}", if waiting.get() { "Waiting for Tailscale…" } else { "Turn on Remote Access to pair a device." }))
    });
    let paired = memo(move || m.pairing.with(|p| p.as_ref().is_some_and(|p| !p.routes.is_empty())));
    all.child_if(paired, move || codes(m, coded));
    all
}

fn codes(m: Mobile, coded: Signal<bool>) -> El {
    let app = m.app;
    let desktop = signal(false);
    let on_pairing = move |f: fn(&MobilePairing) -> String| memo(move || m.pairing.with(|p| p.as_ref().filter(|p| !p.routes.is_empty()).map(f).unwrap_or_default()));
    let all = col().gap(12.0);
    all.child(row().justify(Justify::Center).child(segmented([Segment::new(false, "iPhone & iPad").icon(icons::SMARTPHONE), Segment::new(true, "PC & Mac").icon(icons::LAPTOP)], move || desktop.get(), false, move |v| desktop.set(v)).label("Pair device type")));
    let moved = m.status(|s| s.port_moved.as_ref().map(|p| (p.saved, p.port)));
    all.child_if(memo(move || moved.with(Option::is_some)), move || {
        let said = move || moved.get().unwrap_or_default();
        let amber: Out = || tokens().amber;
        rich(move || {
            let (saved, port) = said();
            Rich::new().text(&format!("Port {saved} is in use (is ")).span("klein serve", Type::new(size::TEXT_MICRO, 18.0).mono().span())
                .text(&format!(" running?), so previously paired devices can't reach this computer on it. Free the port and restart Remote Access, or pair again on port {port}."))
        }).typed_as(Type::META.body()).color(amber).role(Role::Alert)
    });
    let payload = on_pairing(|p| p.routes[0].payload.clone());
    let strong = Type::META.weight(700.0);
    let hint: Out = || tokens().secondary;
    all.child_if(move || !desktop.get(), move || {
        col().gap(12.0).children([qr(payload), marked("Open *Klein for iOS* with Tailscale on and scan this QR code.", Type::META, hint, strong, strong)])
    });
    all.child_if(move || desktop.get() && coded.get(), move || pair_card(m, hint));
    let access = Access::new(app);
    all.child(paired_rows(access, Place::Dialog));
    let address = memo(move || m.pairing.with(|p| p.as_ref().map(|p| p.tailscale_ip.clone().unwrap_or_else(|| p.routes.first().map(|r| host(&r.url)).unwrap_or_default())).unwrap_or_default()));
    let devices = m.status(|s| s.phones.unwrap_or(0.0));
    let small = Type::new(size::TEXT_META, 20.0);
    all.child(ruled(row().align(Align::Center).justify(Justify::Between).pad_each(0.0, 13.0, 0.0, 0.0), hairline).children([
        row().align(Align::Center).gap(6.0).children([words("Tailscale", small).color(muted).w(72.0).shrink(0.0), words(address, small).color(foreground)]),
        words(move || match devices.get() {
            0.0 => "No devices".to_owned(),
            1.0 => "1 connected".into(),
            n => format!("{n} connected"),
        }, small).color(move || if devices.get() > 0.0 { tokens().green } else { tokens().muted }).role(Role::Status).live(Say::Polite),
    ]));
    let (open, shown) = (signal(false), signal(false));
    effect(move || if !open.get() { shown.set(false) });
    all.child(disclosure("Connection details", None, open, details(m, shown, payload, on_pairing)));
    all.child_if(memo(move || m.notice.with(Option::is_some)), move || dialog_hint(move || m.notice.get().unwrap_or_default().to_owned()).role(Role::Status).live(Say::Polite))
}

fn pair_card(m: Mobile, hint: Out) -> El {
    _ = every(Duration::from_secs(1), move || m.now.set(time::now()));
    let code = memo(move || m.pairing.with(|p| p.as_ref().and_then(|p| p.pair_code.as_ref()).map(|c| (c.code.clone(), c.expires_at))).unwrap_or_default());
    let expired = memo(move || m.now.get() >= code.with(|c| c.1));
    let set = Type::new(28.0, 40.0).weight(500.0).tracking(0.06).tabular();
    let text = rich(move || Rich::new().span(&code.with(|c| c.0.clone()), SpanStyle { strike: expired.get(), ..SpanStyle::default() })).typed_as(set)
        .color(move || if expired.get() { tokens().muted } else { tokens().foreground }).selectable().focus_ring(false);
    let copy = CopyButton::new("Copy code", move || Some(code.with(|c| c.0.clone()))).variant(Variant::Primary).appearance(Appearance::Both).el();
    let fresh = Button::new("New code").disabled(m.refreshing).lead(move |ink| col().size(14.0, 14.0).swap(m.refreshing, move |on| turning(on, 14.0, ink))).on_click(move || m.refresh()).el();
    let strong = Type::META.weight(700.0);
    col().align(Align::Start).gap(4.0).pad(0.0, 4.0).children([
        words("Pairing code", Type::META).color(muted),
        text,
        words(move || if expired.get() { "Code expired — generate a new one".to_owned() } else { format!("Valid for {}", remaining(code.with(|c| c.1), m.now.get())) }, Type::META).color(muted),
        row().gap(8.0).pad_each(0.0, 8.0, 0.0, 0.0).children([copy, fresh]),
        marked("Enter this code on the other computer under *Settings → Machines → Add computer*.", Type::META, hint, strong, strong),
    ])
}
fn details(m: Mobile, shown: Signal<bool>, payload: Signal<String>, on: impl Fn(fn(&MobilePairing) -> String) -> Signal<String>) -> El {
    let small = Type::new(size::TEXT_META, 20.0);
    let line = move |key: &str, value: Option<El>, actions: Vec<El>| {
        let r = row().gap(8.0).child(words(key.to_owned(), small).color(muted).w(72.0).shrink(0.0));
        if let Some(v) = value {
            r.child(v.min_w(0.0).shrink(1.0));
        }
        if !actions.is_empty() {
            r.child(col().grow()).child(row().gap(12.0).shrink(0.0).children(actions));
        }
        r
    };
    let said = move |s: Signal<String>| words(s, small).color(foreground).selectable().focus_ring(false);
    let token = on(|p| p.token.clone());
    let veiled = memo(move || if shown.get() { token.get() } else { format!("{}{}", token.with(|t| t.chars().take(4).collect::<String>()), "•".repeat(12)) });
    let show = Button::new(move || if shown.get() { "Hide".to_string() } else { "Show".into() }).size(Size::Sm).variant(Variant::Link).name(move || if shown.get() { "Hide token".to_string() } else { "Show token".into() }).expanded(shown)
        .on_click(move || shown.update(|s| *s = !*s)).el();
    let copy = |label: &'static str, of: Signal<String>| CopyButton::new(label, move || Some(of.get())).size(Size::Sm).variant(Variant::Link).appearance(Appearance::Text).el();
    let pin = on(|p| {
        let all: Vec<char> = p.fingerprint.as_deref().unwrap_or_default().chars().collect();
        all.chunks(4).map(|c| c.iter().collect::<String>()).collect::<Vec<_>>().join(" ")
    });
    _ = m;
    col().gap(4.0).pad(2.0, 2.0).children([
        line("Server", Some(said(on(|p| p.routes[0].url.clone()))), vec![]),
        line("Token", Some(said(veiled)), vec![show, copy("Copy token", token)]),
    ]).child_if(memo(move || pin.with(|p| !p.is_empty())), move || line("Certificate", Some(said(pin)), vec![])).child(line("Direct link", None, vec![copy("Copy klein:// link", payload)]))
}

trait TypedAs {
    fn typed_as(self, t: Type) -> El;
}
impl TypedAs for El {
    fn typed_as(self, t: Type) -> El {
        use klein_look::Typed;
        self.typed(t)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// As uqr draws them for the same links, in size and in every module.
    #[test]
    fn the_codes_are_those_of_electron() {
        let pin = "ab12".repeat(16);
        let links = [
            ("klein://connect?url=ws%3A%2F%2F100.64.1.2%3A12199%2Fws&token=t".to_owned(), 35, 0x2e0b_dcbd_db1c_b1ae_u64),
            (format!("klein://connect?url=wss%3A%2F%2F100.64.10.5%3A12199%2Fws&token=tok_synthetic_0123456789&name=studio&fp={pin}"), 51, 0x560e_9b88_ff6e_6083),
            (format!("klein://connect?url=wss%3A%2F%2Fada.tail0000.ts.net%3A12244%2Fws&token={}&name=B%C3%BCro&fp={pin}", "Zz9-_".repeat(9)), 55, 0xff56_54a5_8aeb_503f),
        ];
        for (link, size, sum) in links {
            let all = modules(&link).unwrap();
            let got = all.iter().flatten().fold(0xcbf2_9ce4_8422_2325_u64, |h, on| (h ^ u64::from(*on)).wrapping_mul(0x100_0000_01b3));
            assert_eq!((all.len(), got), (size, sum), "{link}");
        }
    }

    #[test]
    fn the_time_left_is_counted_in_whole_seconds() {
        assert_eq!([0.0, 900.0, 1000.0, 61_500.0, 300_000.0].map(|ms| remaining(ms, 0.0)), ["Expired", "Expired", "1s", "1m 01s", "5m 00s"]);
    }
}
