//! Settings → Tools and MCP → Sites: what agents published, its address, its password, and taking it offline.

use crate::{common::*, mcp_host::empty, servers::busy_lead};
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_look::{Type, icons, tokens, words};
use klein_wire::*;

const KEPT: &str = "Tailscale sites require this computer to stay online. Passwords encrypt the page only. Anyone with a link can access images and files. Klein saves generated passwords in your keyring and never stores passwords you enter.";

fn host_label(host: &SiteHost) -> &'static str {
    match host {
        SiteHost::Cloudflare => "Cloudflare Pages",
        SiteHost::Github => "GitHub Pages",
        SiteHost::Tailnet => "Tailscale, your devices",
        SiteHost::Funnel => "Tailscale Funnel",
        _ => "",
    }
}
/// The address without its scheme or trailing slash, as a person reads it out.
fn short(url: &str) -> String {
    let s = url.strip_prefix("https://").unwrap_or(url);
    s.strip_suffix('/').unwrap_or(s).to_owned()
}
fn message<M>(s: impl Prop<String, M>) -> El {
    words(s, Type::META).color(|| tokens().rose)
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Known {
    Loading,
    Unavailable,
    None,
    Some,
}

pub fn sites(app: App) -> El {
    app.load_sites();
    let note_left = signal(None::<String>);
    let known = memo(move || match app.sites.with(|s| s.as_ref().map(|s| s.is_empty())) {
        Some(true) => Known::None,
        Some(false) => Known::Some,
        None if app.sites_unavailable.get() => Known::Unavailable,
        None => Known::Loading,
    });
    // What was left behind when one was unpublished, such as a repository.
    let left = move || col().child_if(memo(move || note_left.with(Option::is_some)), move || col().pad_each(0.0, 0.0, 0.0, 8.0).child(message(move || note_left.get().unwrap_or_default()).selectable().focus_ring(false).role(Role::Status).live(Say::Polite)));
    col().swap(known, move |known| match known {
        Known::Unavailable => col().align(Align::Start).children([
            message("Couldn’t load published sites.").selectable().focus_ring(false).role(Role::Alert),
            row().child(Button::new("Try again").on_click(move || {
                app.sites.set(None);
                app.sites_unavailable.set(false);
                app.load_sites();
            }).el()),
        ]),
        Known::Loading => row().align(Align::Center).gap(8.0).min_h(48.0).pad(0.0, 12.0).role(Role::Status).children([spinner(14.0).color(muted), words("Loading…", SMALL).color(muted)]),
        Known::None => col().children([left(), empty(icons::GLOBE, words("Ask an agent to publish a page or folder.", Type::UI).color(muted))]),
        Known::Some => {
            let all = memo(move || app.sites.with(|s| s.as_ref().map(|s| s.as_ref().clone())).unwrap_or_default());
            let first = memo(move || all.with(|a| a.first().map(|s| s.id.clone())));
            let list = col().each(move || all.get(), |s| s.id.clone(), move |s| {
                let id = s.peek().id;
                site(app, s, memo(move || first.with(|f| f.as_ref() != Some(&id))), note_left)
            });
            col().children([left(), list, note(KEPT, 6.0)])
        }
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Busy {
    Unpublish,
    Password,
}

fn site(app: App, s: Signal<SiteSummary>, above: Signal<bool>, left: Signal<Option<String>>) -> El {
    let id = s.peek().id;
    let (busy, editing, password, said) = (signal(None::<Busy>), signal(false), signal(String::new()), signal(None::<(bool, String)>));
    let any = memo(move || busy.get().is_some());
    let change_button = signal(None::<El>);
    let end = move || {
        editing.set(false);
        password.set(String::new());
        soon(move || if let Some(b) = change_button.peek() { b.autofocus(); });
    };
    let of = id.clone();
    let unpublish = move || {
        busy.set(Some(Busy::Unpublish));
        said.set(None);
        app.sites_unpublish(&of).then(move |r| {
            match r {
                // The row goes with the list.
                Ok(r) => if r.note.is_some() { left.set(r.note) },
                Err(e) => said.set(Some((true, e))),
            }
            busy.set(None);
        });
    };
    let of = id.clone();
    let publish = move |generate: bool| {
        // As long as JavaScript counts it.
        if any.peek() || !generate && password.with(|p| p.encode_utf16().count()) < 4 {
            return;
        }
        busy.set(Some(Busy::Password));
        said.set(None);
        let typed = password.peek();
        app.sites_change_password(&of, (!generate).then_some(typed.as_str())).then(move |r| {
            match r {
                Ok(r) => {
                    end();
                    said.set(Some((false, if r.password.is_some() { "New password published. Use Copy password to share it." } else { "New password published." }.into())));
                }
                Err(e) => said.set(Some((true, e))),
            }
            busy.set(None);
        });
    };
    let publish = std::rc::Rc::new(publish);

    let locked = memo(move || s.with(|s| s.access == SiteAccess::Password));
    let title = Tip::title(words(move || s.with(|s| s.title.clone()), Type::UI).color(foreground).one_line(), move || s.with(|s| s.title.clone()));
    let go = move || klein_kit::open_link(&s.peek().url);
    let over = signal(false);
    let ink = klein_look::motion::eased(move || if over.get() { tokens().foreground } else { tokens().muted }, 0.0, klein_look::motion::EASE);
    let link = underlined(move || s.with(|s| short(&s.url)), SMALL_CODE, ink, 2.0, move || over.get()).on_hover(move |on| over.set(on)).on_click(go).role(Role::Link).label(move || s.with(|s| short(&s.url)));
    Tip::title(link, move || s.with(|s| s.url.clone()));
    // Counted up each minute, as the rest of the window.
    let line = move || {
        app.now.get();
        s.with(|s| format!("{} · {} · published {}", host_label(&s.host), if s.access == SiteAccess::Password { "Password" } else { "Public" }, relative(s.published_at)))
    };
    let words_of = col().gap(3.0).grow().min_w(0.0).children([title, row().child(link.min_w(0.0)), facts(line, Type::META, muted).min_w(0.0).clip()]);

    let acts = row().align(Align::Center).gap(2.0).shrink(0.0);
    acts.child_if(locked, move || {
        let b = Button::new("Change password").size(Size::Sm).disabled(any).expanded(editing).on_click(move || {
            if editing.peek() { end() } else { editing.set(true) }
            said.set(None);
        }).el();
        change_button.set(Some(b));
        on_cleanup(move || change_button.set(None));
        b
    });
    acts.child(Button::new("Unpublish").size(Size::Sm).disabled(any).lead(move |ink| busy_lead(memo(move || busy.get() == Some(Busy::Unpublish)), ink)).on_click(move || {
        let now = s.peek();
        confirm(app, ConfirmDialog::new(format!("Unpublish {}?", now.title), format!("This takes the site offline at {}", now.url), "Unpublish", unpublish.clone()).danger(), || ());
    }).el());
    let of = id;
    // The icons keep their places from row to row: a site without a kept password keeps the key's place empty.
    acts.child(row().w(28.0).child_if(memo(move || s.with(|s| s.password_kept == Some(true))), move || {
        let of = of.clone();
        CopyButton::later("Copy password", move |done| app.sites_password(&of).then(move |r| done(r.ok().flatten()))).icon(icons::KEY_ROUND).el()
    }));
    acts.child(CopyButton::new("Copy link", move || Some(s.with(|s| s.url.clone()))).el());
    acts.child(IconButton::painted("Open", |ink| klein_look::icon(icons::EXTERNAL_LINK, 14.0).color(ink)).on_click(go).el().role(Role::Link));

    let e = findable(col().gap(8.0).role(Role::Group).label(move || s.with(|s| s.title.clone()))).child(row().align(Align::Center).justify(Justify::Between).wrap().gap_xy(16.0, 16.0).min_w(0.0).children([words_of.min_w(180.0), acts]));
    effect(move || _ = e.pad_each(0.0, if above.get() { 13.0 } else { 12.0 }, 0.0, 12.0));
    e.child(col().click_through().pin(Some(0.0), Some(0.0), Some(0.0), None).h(1.0).bg(hairline).visible(above));
    e.child_if(editing, move || {
        let (a, b, c) = (publish.clone(), publish.clone(), publish.clone());
        let field = TextField::new(password).password().label(move || format!("New password for {}", s.with(|s| s.title.clone()))).hint("New password (at least 4 characters)").autofocus().disabled(any).on_submit(move |_| a(false)).el().grow().min_w(0.0)
            .on_key(move |k| {
                let out = is_escape(k);
                if out {
                    end();
                }
                out
            });
        row().wrap().align(Align::Center).gap_xy(6.0, 6.0).children([
            field.min_w(180.0),
            Button::new("Generate and publish").variant(Variant::Ghost).disabled(any).on_click(move || b(true)).el(),
            Button::new("Save and publish").variant(Variant::Page).disabled(move || any.get() || password.with(|p| p.encode_utf16().count() < 4)).lead(move |ink| busy_lead(memo(move || busy.get() == Some(Busy::Password)), ink)).on_click(move || c(false)).el(),
        ])
    });
    e.child_if(memo(move || said.with(Option::is_some)), move || col().swap(memo(move || said.with(|s| s.as_ref().is_some_and(|s| s.0))), move |bad| {
        let text = move || said.get().map(|s| s.1).unwrap_or_default();
        if bad { message(text).selectable().focus_ring(false).role(Role::Alert) } else { words(text, Type::META).color(muted).role(Role::Status).live(Say::Polite) }
    }))
}
