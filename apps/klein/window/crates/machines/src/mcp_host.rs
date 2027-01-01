//! Klein's own MCP endpoint, which `klein serve` hosts on one of the user's servers: on or off, the address clients use, and
//! API keys.

use crate::{common::*, inside::Inside};
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, icons, size, tokens, words};
use klein_model::{js, shared::{chat_modes::{mode_label, working_mode_options}, ipc::LOCAL_CONNECTION_ID}};
use klein_wire::*;
use std::time::Duration;

/// Where the page keeps which server it showed.
const HOST_KEY: &str = "klein.mcpHost";
const CODE: Type = Type::new(size::TEXT_META, 18.75).body().mono();

fn status() -> McpHostAction {
    McpHostAction::Status(McpHostActionStatus::default())
}
fn configure(enabled: Option<bool>, public_url: Option<Option<String>>) -> McpHostAction {
    McpHostAction::Configure(McpHostActionConfigure { enabled, public_url, ..Default::default() })
}

#[derive(Clone, Copy)]
struct Host {
    app: App,
    host: Signal<Option<ConnectionInfo>>,
    status: Signal<Option<McpHostStatus>>,
    loading: Signal<bool>,
    error: Signal<Option<String>>,
    public_url: Signal<String>,
    created: Signal<Option<String>>,
}
impl Host {
    fn run(self, action: McpHostAction, done: impl FnOnce(Option<McpHostResult>) + 'static) {
        let Some(host) = self.host.peek() else { return done(None) };
        self.error.set(None);
        self.app.mcp_host(&host.id, &action).then(move |r| done(match r {
            Ok(r) => {
                self.status.set(Some(r.status.clone()));
                Some(r)
            }
            Err(e) => {
                self.error.set(Some(e));
                None
            }
        }));
    }
    fn label(self) -> String {
        self.host.with(|h| h.as_ref().map(|h| h.label.clone())).unwrap_or_default()
    }
    fn address(self) -> String {
        self.status.with(|s| s.as_ref().map(|s| s.public_url.clone().unwrap_or_else(|| s.url.clone()))).unwrap_or_default()
    }
}

/// On some of a computer's own servers. Without one, a way to add it.
pub fn klein_mcp(app: App) -> El {
    let remotes = memo(move || app.connections.with(|all| all.iter().filter(|c| c.kind == ConnectionInfoKind::Remote && c.id != LOCAL_CONNECTION_ID).cloned().collect::<Vec<_>>()));
    let kept = app.keep.get(HOST_KEY);
    let at = signal(kept);
    let host = memo(move || remotes.with(|r| r.iter().find(|c| at.with(|a| a.as_ref() == Some(&c.id))).or(r.first()).cloned()));
    let h = Host { app, host, status: signal(None), loading: signal(false), error: signal(None), public_url: signal(String::new()), created: signal(None) };
    // Asked on picking a server, and again once it is back.
    let there = Alive::new();
    let ask = memo(move || host.with(|h| h.as_ref().map(|h| (h.id.clone(), h.status == ConnectionStatus::Connected))));
    effect(move || {
        let Some(asked) = ask.get() else { return };
        untrack(|| {
            h.loading.set(true);
            h.status.set(None);
            h.created.set(None);
            app.mcp_host(&asked.0, &status()).then(move |r| {
                if !there.get() || ask.peek().as_ref() != Some(&asked) {
                    return;
                }
                match r {
                    Ok(r) => {
                        h.public_url.set(r.status.public_url.clone().unwrap_or_default());
                        h.status.set(Some(r.status));
                        h.error.set(None);
                    }
                    Err(e) => h.error.set(Some(e)),
                }
                h.loading.set(false);
            });
        });
    });
    col().swap(memo(move || host.with(Option::is_some)), move |any: bool| {
        if !any {
            return empty(icons::SERVER, marked("Klein MCP requires a server running `klein serve`.", Type::UI, muted, Type::UI, Type::new(size::TEXT_CODE, 20.0).body().mono()))
                .child(Button::new("Add a server").variant(Variant::Primary).icon(icons::PLUS, 14.0).on_click(move || app.show_machines(None, None)).el());
        }
        let pick = Select::new(move || remotes.with(|r| r.iter().map(|c| (c.id.clone(), c.label.clone())).collect::<Vec<_>>()), move || host.with(|h| h.as_ref().map(|h| h.id.clone())).unwrap_or_default(), move |id: String| {
            app.keep.set(HOST_KEY, &id);
            at.set(Some(id));
        }).el().w(200.0);
        let group = col().child(SettingsRow::new("Server").el(pick));
        group.child_if(h.loading, move || {
            ruled(row().align(Align::Center).gap(8.0).min_h(48.0).pad_each(0.0, 13.0, 0.0, 12.0), hairline).role(Role::Status).children([spinner(14.0).color(muted), words(move || format!("Asking {}…", h.label()), SMALL).color(muted)])
        });
        let there = memo(move || !h.loading.get() && h.status.with(Option::is_some));
        group.child_if(there, move || about(h));
        let all = col().child(group);
        all.child_if(memo(move || h.error.with(Option::is_some)), move || words(move || h.error.get().unwrap_or_default(), Type::META).color(|| tokens().rose).selectable().focus_ring(false).role(Role::Alert));
        all.child_if(there, move || keys(h))
    })
}
/// An icon over what is missing, and what to do about it.
pub fn empty(icon: klein_look::icons::Icon, text: El) -> El {
    col().align(Align::Start).gap(12.0).pad_each(0.0, 8.0, 0.0, 16.0).children([klein_look::icon(icon, 20.0).color(muted), text])
}

fn about(h: Host) -> El {
    let on = toggle(move || h.status.with(|s| s.as_ref().is_some_and(|s| s.enabled)), false, move |on| h.run(configure(Some(on), None), |_| ()));
    let code = words(move || h.address(), Type::new(size::TEXT_CODE, 20.0).body().mono()).color(foreground).one_line().selectable().focus_ring(false).min_w(0.0).shrink(1.0);
    Tip::title(code, move || h.address());
    let copy = CopyButton::new("Copy address", move || Some(h.address())).el();
    let url = TextField::new(h.public_url).mono().hint("https://…/mcp");
    let save = move || {
        let text = js::trim(&h.public_url.peek()).to_owned();
        let kept = h.status.peek().and_then(|s| s.public_url).unwrap_or_default();
        if text != kept {
            h.run(configure(None, Some(Some(text).filter(|t| !t.is_empty()))), move |r| if let Some(r) = r { h.public_url.set(r.status.public_url.unwrap_or_default()) });
        }
    };
    let url = url.on_submit(move |_| save()).el().w(200.0);
    Inside::new(save).part(url);
    col().children([
        SettingsRow::new("Serve MCP clients").hint("Clients need an API key.").divided().el(on),
        SettingsRow::new("Address").divided().el(row().align(Align::Center).gap(2.0).min_w(0.0).max_w(280.0).children([code, copy])),
        SettingsRow::new("Public URL").hint("Use the proxy address if the server is behind one.").divided().el(url),
    ])
}

fn keys(h: Host) -> El {
    let all = memo(move || h.status.with(|s| s.as_ref().map(|s| s.keys.clone())).unwrap_or_default());
    let group = col();
    let none = memo(move || all.with(Vec::is_empty));
    group.child_if(none, || row().align(Align::Center).min_h(48.0).pad(0.0, 12.0).child(words("No keys yet.", SMALL).color(muted)));
    let first = memo(move || all.with(|a| a.first().map(|k| k.id.clone())));
    group.child(col().each(move || all.get(), |k| k.id.clone(), move |k| key_row(h, k, memo(move || first.with(|f| f.as_ref() != Some(&k.peek().id))))));
    let can = move |m: &PermissionMode| h.host.with(|h| h.as_ref().and_then(|h| h.permission_modes.as_ref()).is_none_or(|all| all.contains(m)));
    let wanted = signal(PermissionMode::AcceptEdits);
    let most = memo(move || {
        let wanted = wanted.get();
        if can(&wanted) { Some(wanted) } else { working_mode_options().iter().map(|o| o.value.clone()).find(|m| can(m)) }
    });
    group.child(col().swap(memo(move || most.with(Option::is_some)), move |any: bool| {
        if !any {
            return note("Key creation is restricted on this server.", 6.0);
        }
        let (name, creating) = (signal(String::new()), signal(false));
        let create = move || {
            let Some(max_mode) = most.peek().filter(|_| !creating.peek() && !js::trim(&name.peek()).is_empty()) else { return };
            creating.set(true);
            h.run(McpHostAction::CreateKey(McpHostActionCreateKey { name: js::trim(&name.peek()).to_owned(), max_mode, ..Default::default() }), move |r| {
                creating.set(false);
                if let Some(new) = r.and_then(|r| r.created) {
                    h.created.set(Some(new.secret));
                    name.set(String::new());
                }
            });
        };
        let field = TextField::new(name).hint("New key, e.g. Claude on my laptop").label("New key, e.g. Claude on my laptop").on_submit(move |_| create()).el().grow().min_w(0.0);
        let mode = Select::new(move || working_mode_options().iter().filter(|o| can(&o.value)).map(|o| (o.value.clone(), format!("Up to {}", o.label))).collect::<Vec<_>>(), move || most.get().unwrap_or_default(), move |m| wanted.set(m)).confirm().label("Highest permission mode").el().w(168.0).shrink(0.0);
        let go = Button::new("Create").variant(Variant::Page).lead(move |ink| col().size(14.0, 14.0).swap(creating, move |on| if on { spinner(14.0).color(ink) } else { klein_look::icon(icons::PLUS, 14.0).color(ink) }))
            .disabled(move || creating.get() || name.with(|n| js::trim(n).is_empty())).on_click(create).el();
        ruled(row().align(Align::Center).gap(8.0).min_h(48.0).pad_each(0.0, 13.0, 0.0, 12.0), hairline).children([field, mode, go])
    }));
    let about = note(move || format!("Every key can read all sessions on {}. Sessions with broader permissions are read-only.", h.label()), 6.0);
    col().pad_each(0.0, 20.0, 0.0, 0.0).children([col().pad_each(0.0, 0.0, 0.0, 4.0).child(section_title("API keys")), about])
        .child_if(memo(move || h.created.with(Option::is_some)), move || new_key(h, h.created.peek().unwrap_or_default())).child(group)
}

fn key_row(h: Host, k: Signal<McpKeyInfo>, above: Signal<bool>) -> El {
    let (sure, busy) = (signal(false), signal(false));
    // It was not meant after all.
    effect(move || if sure.get() { _ = after(Duration::from_secs(3), move || sure.set(false)) });
    let id = k.peek().id;
    let act = move || {
        if !sure.peek() {
            return sure.set(true);
        }
        busy.set(true);
        h.run(McpHostAction::RevokeKey(McpHostActionRevokeKey { key_id: id.clone(), ..Default::default() }), move |_| busy.set(false));
    };
    let act = std::rc::Rc::new(act);
    // Its look goes with its words, and it keeps the keyboard.
    let had = signal(false);
    let button = row().swap(sure, move |now| {
        let act = act.clone();
        let b = Button::new(if now { "Revoke now" } else { "Revoke" }).variant(if now { Variant::Danger } else { Variant::Secondary }).disabled(busy).lead(move |ink| crate::servers::busy_lead(busy, ink)).on_click(move || {
                had.set(true);
                act();
            }).el();
        if had.peek() {
            b.autofocus();
        }
        b
    });
    let small = Type::META;
    let facts = row().wrap().gap_xy(10.0, 0.0).children([
        words(move || k.with(|k| format!("{}…", k.prefix)), SMALL_CODE).color(muted),
        words(move || k.with(|k| mode_label(&k.max_mode, None, false).to_owned()), small).color(muted),
        words(move || k.with(|k| format!("created {}", relative(k.created_at))), small).color(muted),
        words(move || k.with(|k| k.last_used_at.map_or("never used".into(), |at| format!("used {}", relative(at)))), small).color(muted),
    ]);
    let top = memo(move || if above.get() { 13.0 } else { 12.0 });
    let e = row().align(Align::Center).justify(Justify::Between).gap(16.0).min_h(48.0).children([col().gap(3.0).min_w(0.0).shrink(1.0).children([words(move || k.with(|k| k.name.clone()), Type::UI).color(foreground), facts]), button.shrink(0.0)]);
    effect(move || _ = e.pad_each(0.0, top.get(), 0.0, 12.0));
    e.child(col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), None).h(1.0).bg(hairline).visible(above))
}

/// Ready-made configurations of clients for a fresh key.
fn snippets(url: &str, secret: &str) -> [(&'static str, String); 2] {
    let json = serde_json::json!({ "mcpServers": { "klein": { "type": "http", "url": url, "headers": { "Authorization": format!("Bearer {secret}") } } } });
    [
        ("Claude Code", format!("claude mcp add --transport http klein {url} --header \"Authorization: Bearer {secret}\"")),
        ("JSON (Cursor, .mcp.json…)", serde_json::to_string_pretty(&json).unwrap_or_default()),
    ]
}
fn new_key(h: Host, secret: String) -> El {
    let shown = signal(0usize);
    let of = secret.clone();
    let all: Signal<[(&'static str, String); 2]> = memo(move || snippets(&h.address(), &of));
    let code = |s: El, copy: El| {
        row().align(Align::Start).gap(6.0).pad_each(10.0, 2.0, 2.0, 2.0).radius(size::RADIUS_MD).bg(|| tokens().well).children([col().grow().min_w(0.0).pad(0.0, 6.0).child(s.color(foreground).selectable().focus_ring(false)), copy])
    };
    let key = secret.clone();
    col().gap(12.0).pad(17.0, 17.0).radius(size::CARD_RADIUS).bg(|| tokens().card).border(1.0, || tokens().border).children([
        row().align(Align::Center).gap(8.0).children([klein_look::icon(icons::KEY_ROUND, 14.0).color(|| tokens().green), words("Copy this key now. It won't be shown again.", Type::UI).color(|| tokens().green)]),
        code(words(secret, CODE), CopyButton::new("Copy key", move || Some(key.clone())).el()),
        row().child(segmented([Segment::new(0, "Claude Code"), Segment::new(1, "JSON (Cursor, .mcp.json…)")], move || shown.get(), false, move |i| shown.set(i)).label("Client configuration")),
        col().swap(shown, move |i: usize| {
            let name = all.with(|a| a[i].0);
            code(words(move || all.with(|a| a[i].1.clone()), CODE), CopyButton::new(format!("Copy {name} config"), move || Some(all.with(|a| a[i].1.clone()))).el())
        }),
        row().justify(Justify::End).child(Button::new("Done").on_click(move || h.created.set(None)).el()),
    ])
}
