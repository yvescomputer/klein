//! The computers paired with this one, over Tailscale and running Klein or `klein serve`, and adding another. Most only
//! need the pair code shown there.

use crate::common::*;
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, icons, size, tokens, words};
use klein_model::{js, machine_status::machine_line, shared::{ipc::{is_secure_server_url, parse_connect_link, ConnectLink}, pair_code::{decode_pair_code, format_pair_code}}, state::connection_status_text};
use klein_wire::*;
use std::collections::HashMap;

/// An address typed without a scheme, and not half way through one, is dialled as wss://, klein serve's default, so it
/// needs the pin field too.
fn schemeless(text: &str) -> bool {
    let text = js::trim(text).to_ascii_lowercase();
    let scheme = text.split_once("://").is_some_and(|(s, _)| s.starts_with(|c: char| c.is_ascii_lowercase()) && s.chars().all(|c| c.is_ascii_alphanumeric() || "+.-".contains(c)));
    let half = ["ws", "wss", "http", "https"].iter().any(|s| {
        let whole = format!("{s}://");
        !text.is_empty() && whole.starts_with(&text)
    });
    !text.is_empty() && !scheme && !half
}

pub fn remote_access_hint(mobile: &MobileStatus) -> String {
    if mobile.waiting.is_some() {
        return "On, waiting for Tailscale to connect.".into();
    }
    if !mobile.running {
        return "Connect devices over Tailscale.".into();
    }
    if let Some(moved) = &mobile.port_moved {
        return format!("Listening on port {}. Paired devices need the new code.", moved.port);
    }
    let devices = match mobile.phones.unwrap_or(0.0) {
        0.0 => "No device".into(),
        1.0 => "1 device".into(),
        n => format!("{n} devices"),
    };
    format!("On via Tailscale. {devices} connected.")
}

/// What a row does for a computer: its screen, its terminal.
#[derive(Clone)]
pub struct Opens {
    pub screen: std::rc::Rc<dyn Fn(&str)>,
    pub terminal: std::rc::Rc<dyn Fn(&str)>,
    /// What stood in the way, by connection.
    pub notes: Signal<HashMap<String, String>>,
}

#[derive(Clone, Copy)]
struct Servers {
    app: App,
    /// The saved server the form edits. None while adding one.
    editing: Signal<Option<String>>,
    adding: Signal<bool>,
    reveal: Signal<bool>,
    saved: Signal<Vec<ConnectionInfo>>,
    setup: Signal<bool>,
    manual: Signal<bool>,
    code: Signal<String>,
    pairing: Signal<bool>,
    pair_error: Signal<Option<String>>,
    found: Signal<Option<TailscaleDiscovery>>,
    looking: Signal<bool>,
    label: Signal<String>,
    url: Signal<String>,
    token: Signal<String>,
    pin: Signal<String>,
    busy: Signal<bool>,
    error: Signal<Option<String>>,
    removing: Signal<bool>,
    code_field: Signal<Option<El>>,
    add_button: Signal<Option<El>>,
    url_field: Signal<Option<El>>,
    token_field: Signal<Option<El>>,
}

fn focus(at: Signal<Option<El>>) {
    if let Some(e) = at.peek() {
        e.autofocus();
    }
}

impl Servers {
    fn reset(self) {
        self.manual.set(false);
        self.adding.set(false);
        self.code.set(String::new());
        self.pair_error.set(None);
        self.editing.set(None);
        for s in [self.label, self.url, self.token, self.pin] {
            s.set(String::new());
        }
        self.error.set(None);
        soon(move || focus(if self.add_button.peek().is_some() { self.add_button } else { self.code_field }));
    }
    fn edit(self, c: &ConnectionInfo) {
        let url = c.url.clone().unwrap_or_default();
        self.label.set(if c.label == url { String::new() } else { c.label.clone() });
        self.url.set(url);
        self.token.set(String::new());
        self.pin.set(c.fingerprint.clone().unwrap_or_default());
        self.error.set(None);
        self.editing.set(Some(c.id.clone()));
        let blocked = c.status == ConnectionStatus::Blocked;
        soon(move || focus(if blocked { self.token_field } else { self.url_field }));
    }
    fn look(self) {
        self.looking.set(true);
        self.app.discover_tailscale_peers().then(move |r| {
            // Discovery is purely helpful; pair codes work without it.
            if let Ok(r) = r {
                self.found.set(Some(r));
            }
            self.looking.set(false);
        });
    }
    fn pair(self) {
        let Some(code) = decode_pair_code(&self.code.peek()).filter(|_| !self.pairing.peek()) else { return };
        self.pairing.set(true);
        self.pair_error.set(None);
        self.app.pair_with_code(&code, None).then(move |r| {
            self.pairing.set(false);
            match r {
                Ok(()) => self.reset(),
                Err(e) => self.pair_error.set(Some(e)),
            }
        });
    }
    /// A pasted klein://connect link, the text of the QR code, fills every field at once.
    fn apply(self, link: ConnectLink) {
        self.error.set(None);
        self.url.set(link.url);
        self.token.set(link.token);
        self.pin.set(link.fingerprint.unwrap_or_default());
        if let Some(name) = link.name.filter(|_| js::trim(&self.label.peek()).is_empty()) {
            self.label.set(name);
        }
    }
    fn secure(self) -> bool {
        self.url.with(|u| is_secure_server_url(u) || schemeless(u))
    }
    fn ready(self) -> bool {
        self.url.with(|u| !js::trim(u).is_empty()) && (self.editing.with(Option::is_some) || self.token.with(|t| !js::trim(t).is_empty()))
    }
    fn submit(self) {
        if self.busy.peek() || !untrack(|| self.ready()) {
            return;
        }
        self.busy.set(true);
        self.error.set(None);
        let is = |s: Signal<String>| js::trim(&s.peek()).to_string();
        let some = |s: String| Some(s).filter(|s| !s.is_empty());
        let fingerprint = some(is(self.pin)).filter(|_| untrack(|| self.secure()));
        let (label, url, token) = (is(self.label), is(self.url), is(self.token));
        let asked = match self.editing.peek() {
            Some(id) => self.app.update_server(&UpdateServerRequest { id, label, url, token: some(token), fingerprint }),
            None => self.app.add_server(&AddServerRequest { label, url, token, fingerprint }),
        };
        asked.then(move |r| {
            self.busy.set(false);
            match r {
                Ok(()) => self.reset(),
                Err(e) => self.error.set(Some(e)),
            }
        });
    }
}

/// `reveal` opens the fields for adding a computer: a search found them.
pub fn servers(app: App, reveal: Signal<bool>, opens: Opens) -> El {
    let saved = memo(move || app.connections.with(|all| all.iter().filter(|c| c.kind == ConnectionInfoKind::Remote).cloned().collect::<Vec<_>>()));
    let (editing, adding) = (signal(None::<String>), signal(false));
    let setup = memo(move || editing.with(Option::is_none) && (adding.get() || reveal.get() || saved.with(Vec::is_empty)));
    let text = || signal(String::new());
    let s = Servers {
        app, editing, adding, reveal, saved, setup, manual: signal(false), code: text(), pairing: signal(false), pair_error: signal(None), found: signal(None), looking: signal(false),
        label: text(), url: text(), token: text(), pin: text(), busy: signal(false), error: signal(None), removing: signal(false),
        code_field: signal(None), add_button: signal(None), url_field: signal(None), token_field: signal(None),
    };
    effect(move || if setup.get() { untrack(|| s.look()) });

    let all = col().on_key(move |k| {
        let out = is_escape(k) && (s.editing.peek().is_some() || s.adding.peek()) && !s.removing.peek() && !s.busy.peek() && !s.pairing.peek();
        if out {
            s.reset();
        }
        out
    });
    all.child(head(s));
    all.child_if(setup, move || code_form(s));
    all.child_if(setup, move || disclosure("Manual setup", None, s.manual, form(s)));
    all.child_if(memo(move || saved.with(|s| !s.is_empty())), move || {
        let list = col();
        list.child_if(setup, || col().pad_each(0.0, 12.0, 0.0, 4.0).child(section_title("Paired computers")));
        let (opens, first) = (opens.clone(), memo(move || s.saved.with(|a| a.first().map(|c| c.id.clone()))));
        // Each has a line above it but the first.
        list.each(move || s.saved.get(), |c| c.id.clone(), move |c| server(s, c, memo(move || first.with(|f| f.as_ref() != Some(&c.peek().id))), opens.clone()))
    })
}

fn head(s: Servers) -> El {
    let title = section_title(move || if s.setup.get() { "Add a computer".to_string() } else { "Paired computers".into() });
    let can = memo(move || !s.saved.with(Vec::is_empty) && s.editing.with(Option::is_none) && !s.reveal.get());
    let off = move || s.pairing.get() || s.busy.get();
    row().wrap().align(Align::Center).justify(Justify::Between).gap(12.0).pad(0.0, 4.0).child(title.pad_each(0.0, 0.0, 0.0, 4.0)).child_if(can, move || {
        // Its look changes with its words, and it keeps the keyboard, so it is one button over another.
        let b = row().swap(s.adding, move |adding| {
            let b = if adding { Button::new("Cancel") } else { Button::new("Add computer").variant(Variant::Page).icon(icons::PLUS, 14.0) };
            let e = b.disabled(off).expanded(move || adding).on_click(move || {
                if s.adding.peek() {
                    return s.reset();
                }
                s.adding.set(true);
                soon(move || focus(s.code_field));
            }).el();
            s.add_button.set(Some(e));
            e
        });
        on_cleanup(move || s.add_button.set(None));
        b
    })
}

fn code_form(s: Servers) -> El {
    let bad = memo(move || s.pair_error.with(Option::is_some));
    // What is typed is set as a code; the hint is not.
    let empty = memo(move || s.code.with(String::is_empty));
    let field = TextField::new(s.code).label("Pair Code").hint("Enter a pair code or paste a link").invalid(bad).on_submit(move |_| s.pair()).on_change(move |t| {
        s.pair_error.set(None);
        let code: String = format_pair_code(t).chars().take(16).collect();
        s.code.set(code);
    }).el().grow().min_w(0.0);
    {
        use klein_look::Typed;
        field.typed(move || if empty.get() { Type::new(size::TEXT_UI, 20.0) } else { Type::new(size::TEXT_UI, 20.0).mono().weight(530.0).tracking(0.06) });
    }
    // The whole link, before the field makes a code of it.
    field.on_paste(move |p| {
        let Pasted::Text(t) = p else { return false };
        let Some(link) = parse_connect_link(&t) else { return false };
        s.code.set(String::new());
        s.pair_error.set(None);
        s.apply(link);
        s.manual.set(true);
        soon(move || focus(s.url_field));
        true
    });
    s.code_field.set(Some(field));
    on_cleanup(move || s.code_field.set(None));
    let good = memo(move || s.code.with(|c| decode_pair_code(c).is_some()));
    let send = Button::new("Connect").variant(Variant::Primary).disabled(move || s.pairing.get() || !good.get()).lead(move |ink| busy_lead(s.pairing, ink)).on_click(move || s.pair()).el();
    let e = col().gap(8.0).pad(0.0, 6.0);
    e.child(row().gap(8.0).children([field, send]));
    e.child(col().swap(bad, move |bad| if bad {
        failure(move || s.pair_error.get().unwrap_or_default(), 18.0)
    } else {
        let t = Type::META;
        marked("Get the code on the other computer, in Klein: *Settings → Machines → Pair a device → PC & Mac*. Or run `klein serve` there. That computer decides what this one may do.", t, muted, t.weight(700.0), Type::new(size::TEXT_CODE, 18.0).body().mono())
    }));
    let known = memo(move || s.saved.with(|all| all.iter().filter_map(|c| url::Url::parse(c.url.as_deref()?).ok()?.host_str().map(String::from)).collect::<Vec<_>>()));
    let peers = memo(move || s.found.with(|f| f.as_ref().map_or(vec![], |f| f.peers.iter().filter(|p| p.online && known.with(|k| !k.contains(&p.ip))).cloned().collect::<Vec<_>>())));
    e.child_if(memo(move || !peers.with(Vec::is_empty)), move || {
        let again = IconButton::painted("Refresh Tailscale computers", move |ink| col().size(12.0, 12.0).swap(s.looking, move |on| turning(on, 12.0, ink))).size(Size::Xs).disabled(s.looking).on_click(move || s.look()).el();
        let head = row().align(Align::Center).justify(Justify::Between).children([words("Online on your Tailscale", SMALL).color(muted), again]);
        ruled(col().gap(4.0).pad_each(0.0, 9.0, 0.0, 0.0), hairline).child(head).child(col().gap(4.0).each(move || peers.get(), |p| p.id.clone(), move |p| peer(s, p)))
    })
}
/// The arrows that go round while something is read again.
pub fn turning(on: bool, px: f32, ink: Ink) -> El {
    let e = klein_look::icon(icons::REFRESH_CW, px).color(ink);
    if on {
        let clock = ambient::clock(|| true);
        e.rotate(move || ((clock.get() / 0.9).fract() * 360.0) as f32);
    }
    e
}
/// A spinner before the words of a button while it works. It takes no room otherwise.
pub fn busy_lead(on: Signal<bool>, ink: Ink) -> El {
    col().child_if(on, move || spinner(14.0).color(ink)).visible(on)
}

fn peer(s: Servers, p: Signal<TailscalePeerInfo>) -> El {
    // The row reaches 8 past the column to the left, and as its width stays, not to the right.
    let e = item_button(Kind::Row, false, move || focus(s.code_field), |_| {
        let name = move || p.with(|p| p.klein_host_name.clone().unwrap_or_else(|| p.host_name.clone()));
        let ready = memo(move || p.with(|p| p.klein_running));
        let state = move || p.with(|p| if !p.klein_running { "Online" } else if p.pair_code_active == Some(true) { "Code ready" } else { "Klein running" }.to_string());
        vec![
            klein_look::icon(icons::LAPTOP, 14.0).color(foreground).shrink(0.0),
            words(name, Type::new(size::TEXT_META, 20.0)).color(foreground).one_line(),
            words(move || p.with(|p| p.ip.clone()), Type::new(size::TEXT_META, 20.0)).color(muted).one_line().grow().min_w(0.0),
            words(state, Type::new(size::TEXT_META, 20.0)).color(move || if ready.get() { tokens().green } else { tokens().muted }).one_line().shrink(0.0),
        ]
    });
    e.radius(size::RADIUS_MD).pad(8.0, 6.0).offset(|| (-8.0, 0.0))
}

fn form(s: Servers) -> El {
    let editing = memo(move || s.editing.with(Option::is_some));
    let e = col().gap(14.0);
    if untrack(|| editing.get()) {
        e.child(col().pad_each(0.0, 22.0, 0.0, 4.0).child(section_title("Edit connection")));
    }
    let send = move |_: &str| s.submit();
    let name = TextField::new(s.label).hint("Optional").on_submit(send).el();
    let url = TextField::new(s.url).hint("wss://100.x.y.z:12199 or klein:// link").on_submit(send).on_change(move |t| if let Some(link) = parse_connect_link(t) { s.apply(link) }).el();
    let token = TextField::new(s.token).password().hint(move || if editing.get() { "Leave blank to keep the saved token".to_string() } else { "From klein serve".into() }).on_submit(send).el();
    s.url_field.set(Some(url));
    s.token_field.set(Some(token));
    on_cleanup(move || {
        s.url_field.set(None);
        s.token_field.set(None);
    });
    let (a, b) = (labeled_field("Name", name), labeled_field("Address", url));
    // Two columns while each has 200.
    let pair = row().gap(14.0).children([a.w(Len::Part(0.5)).shrink(1.0), b.w(Len::Part(0.5)).shrink(1.0)]);
    let wide = pair.measured();
    effect(move || {
        let w = wide.get().0;
        if w > 0.0 {
            let one = w < 414.0;
            pair.wrap().gap_xy(14.0, 14.0);
            a.w(if one { w } else { (w - 14.0) / 2.0 - 0.01 });
            b.w(if one { w } else { (w - 14.0) / 2.0 - 0.01 });
        }
    });
    e.child(pair).child(labeled_field("Token", token));
    e.child_if(memo(move || s.secure()), move || labeled_field("Certificate SHA-256", TextField::new(s.pin).hint("Required for a self-signed certificate").on_submit(send).el()));
    e.child_if(memo(move || s.error.with(Option::is_some)), move || failure(move || s.error.get().unwrap_or_default(), 18.0));
    let code = Type::new(size::TEXT_CODE, 18.0).body().mono();
    let hint = marked("Requires Tailscale (`100.64/10` or `*.ts.net`)", Type::META, muted, Type::META, code).grow().min_w(215.0);
    let actions = row().wrap().align(Align::Center).justify(Justify::End).gap(8.0).child(hint);
    if untrack(|| editing.get()) {
        actions.child(Button::new("Cancel").on_click(move || s.reset()).el());
    }
    actions.child(Button::new(move || if editing.get() { "Save".to_string() } else { "Add connection".into() }).variant(Variant::Primary).disabled(move || s.busy.get() || !s.ready()).lead(move |ink| {
        let plain = untrack(|| editing.get());
        col().swap(s.busy, move |busy| if busy { spinner(14.0).color(ink) } else if plain { col() } else { klein_look::icon(icons::PLUS, 14.0).color(ink) }).visible(move || s.busy.get() || !plain)
    }).on_click(move || s.submit()).el());
    e.child(col().pad_each(0.0, 8.0, 0.0, 0.0).child(actions))
}

/// Its dot is 5 wide here.
pub fn small_dot<M>(c: impl Prop<Conn, M>) -> El {
    conn_dot(c).size(5.0, 5.0).radius(2.5)
}
pub fn conn(c: &ConnectionInfo, pending: bool) -> Conn {
    match c.status {
        _ if pending => Conn::Connecting,
        ConnectionStatus::Connected => Conn::Connected,
        ConnectionStatus::Connecting => Conn::Connecting,
        ConnectionStatus::Blocked => Conn::Blocked,
        _ => Conn::Closed { error: c.error.as_deref().is_some_and(|e| !e.is_empty()) },
    }
}

fn server(s: Servers, c: Signal<ConnectionInfo>, line_above: Signal<bool>, opens: Opens) -> El {
    let app = s.app;
    let id = c.peek().id;
    let of = id.clone();
    let pending = memo(move || app.reconnecting.with(|r| r.contains(&of)) || c.with(|c| c.status == ConnectionStatus::Connecting));
    let of = id.clone();
    let line = memo(move || c.with(|c| {
        if pending.get() {
            return "Connecting…".into();
        }
        if c.status != ConnectionStatus::Connected {
            return c.error.clone().unwrap_or_else(|| connection_status_text(c).to_string());
        }
        app.machines.with(|m| m.machines.iter().find(|m| m.connection.id == of).map_or("Checking…".into(), machine_line))
    }));
    let label = memo(move || c.with(|c| c.label.clone()));
    let of = id.clone();
    let trouble = memo(move || opens.notes.with(|n| n.get(&of).cloned()).filter(|n| !n.is_empty()));
    let said = col().gap(2.0).grow().min_w(0.0).children([words(label, Type::UI).color(foreground), server_line(line, move || c.with(|c| c.url.clone()).unwrap_or_default())])
        .child_if(memo(move || trouble.with(Option::is_some)), move || failure(move || trouble.get().unwrap_or_default(), 20.0));
    let e = findable(row().align(Align::Center).gap(10.0).pad(0.0, 12.0)).children([klein_look::icon(icons::LAPTOP, 16.0).color(muted).shrink(0.0), said, small_dot(move || c.with(|c| conn(c, pending.get())))]);
    let up = memo(move || !pending.get() && c.with(|c| c.status == ConnectionStatus::Connected));
    let (at, acts) = (id.clone(), opens.clone());
    e.child_if(up, move || {
        let (a, b) = ((at.clone(), acts.screen.clone()), (at.clone(), acts.terminal.clone()));
        row().gap(10.0).shrink(0.0).children([
            Button::new("Open screen").size(Size::Sm).icon(icons::MONITOR, 14.0).name(move || format!("Open screen of {}", label.get())).on_click(move || a.1(&a.0)).el(),
            Button::new("Open terminal").size(Size::Sm).icon(icons::SQUARE_TERMINAL, 14.0).name(move || format!("Open terminal on {}", label.get())).on_click(move || b.1(&b.0)).el(),
        ])
    });
    let of = id.clone();
    e.child(MenuButton::new(move || format!("Actions for {}", label.get()), move || {
        let (again, now) = (of.clone(), c.peek());
        let gone = now.clone();
        vec![
            MenuItem::new("Rename or edit…", move || s.edit(&now)).into(),
            MenuItem::new("Reconnect", move || app.reconnect_server(&again)).disabled(pending.peek()).into(),
            MenuItem::new("Remove", move || remove(s, gone.clone())).divided().danger().into(),
        ]
    }).el());
    let of = id;
    let mine = memo(move || s.editing.with(|e| e.as_ref() == Some(&of)));
    let all = col();
    all.child(col().h(1.0).bg(move || tokens().hairline).visible(line_above));
    wrap_narrow(e, said);
    e.radius(size::RADIUS_MD).bg(move || if mine.get() { tokens().faint } else { Color::CLEAR });
    all.child(e).child_if(mine, move || col().pad_each(0.0, 6.0, 0.0, 14.0).child(form(s)))
}
/// In a narrow window what a row can do goes under its words.
fn wrap_narrow(e: El, said: El) {
    let (narrow, wide) = (narrower(620.0), e.measured());
    effect(move || {
        if narrow.get() {
            e.wrap().gap_xy(6.0, 6.0);
            said.min_w((wide.get().0 * 0.4).max(0.0));
        } else {
            e.gap(10.0);
            said.min_w(0.0);
        }
    });
}
/// How a computer is, in one line with the address behind it.
pub fn server_line<M>(line: impl Prop<String, M>, address: impl Fn() -> String + 'static) -> El {
    let e = words(line, SMALL).color(muted).one_line().selectable().focus_ring(false);
    Tip::title(e, address)
}

fn remove(s: Servers, c: ConnectionInfo) {
    let chats = untrack(|| s.app.chats_on(&c.id));
    let body = match chats {
        0 => "Its address, token and certificate pin are forgotten.".to_string(),
        1 => "1 chat ran on it. It stays in your history, but can't continue until you add this server again.".into(),
        n => format!("{n} chats ran on it. They stay in your history, but can't continue until you add this server again."),
    };
    s.removing.set(true);
    let id = c.id;
    confirm(s.app, ConfirmDialog::new(format!("Remove {}?", c.label), body, "Remove", move || {
        if s.editing.peek().as_ref() == Some(&id) {
            s.reset();
        }
        s.app.remove_server(&id);
    }).danger(), move || {
        s.removing.set(false);
        soon(move || focus(s.code_field));
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_address_without_a_scheme_needs_the_pin() {
        for yes in ["100.64.1.2:12199", "host.ts.net", " box ", "wsx"] {
            assert!(schemeless(yes), "{yes}");
        }
        for no in ["", "  ", "w", "wss", "wss:", "wss:/", "https://x", "ws://x", "klein://connect"] {
            assert!(!schemeless(no), "{no}");
        }
    }
}
