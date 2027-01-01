//! Pictures in a chat: what a tool looked at, the board of them under a reply, one of them at full size, and the media,
//! pages and sites a turn showed.

use hayai::*;
use klein_app::App;
use klein_kit::{Button, CopyButton, IconButton, Kind, Size, item_button};
use klein_look::{Type, icons, marks, motion::{BASE, EASE}, size, surface::Surfaces, tokens, words};
use klein_model::{agents::BoardImage, shared::{sites::ShownSite, visualizations::ShownViz}, workgroups::short_path};
use klein_wire::{SiteAccess, SiteHost};
use std::{cell::Cell, rc::Rc};

use crate::{bits::*, cx::Cx};

/// A picture a tool looked at, as it was then.
#[derive(Clone)]
pub(crate) enum Snapshot {
    Loading,
    Missing,
    Here(Picture),
}
impl PartialEq for Snapshot {
    fn eq(&self, other: &Self) -> bool {
        match (self, other) {
            (Snapshot::Loading, Snapshot::Loading) | (Snapshot::Missing, Snapshot::Missing) => true,
            (Snapshot::Here(a), Snapshot::Here(b)) => a == b,
            _ => false,
        }
    }
}

/// The picture a row's tool looked at, read once there is a path.
pub(crate) fn snapshot(cx: &Cx, row: &str, path: Signal<Option<String>>) -> Signal<Snapshot> {
    let now = signal(Snapshot::Missing);
    let (app, facts, row) = (cx.app, cx.facts, row.to_owned());
    let from = memo(move || facts.with(|facts| facts.images_from()));
    let asked = Rc::new(Cell::new(0u32));
    let held = asked.clone();
    on_cleanup(move || held.set(u32::MAX));
    effect(move || {
        let (Some(path), Some(from)) = (path.get(), from.get()) else { return now.set(Snapshot::Missing) };
        now.set(Snapshot::Loading);
        asked.set(asked.get() + 1);
        let (mine, asked) = (asked.get(), asked.clone());
        untrack(|| app.tool_image(&row, &from, &path)).then(move |image| if asked.get() == mine {
            now.set(match image {
                Ok(Some(image)) => Snapshot::Here(picture(image.bytes.to_vec())),
                _ => Snapshot::Missing,
            });
        });
    });
    now
}

/// How large a picture is where it may be at most so wide and high, and never larger than it is.
pub(crate) fn within(of: (u32, u32), most: (f32, f32)) -> (f32, f32) {
    let (w, h) = (of.0.max(1) as f32, of.1.max(1) as f32);
    let part = (most.0 / w).min(most.1 / h).min(1.0);
    (w * part, h * part)
}

/// What shows under the pointer on a tile, and with the keyboard.
fn tile_edge(tile: El, feel: klein_kit::Feel) -> El {
    let edge = move || if feel.hover() { klein_look::fade(tokens().foreground, 0.22) } else { tokens().border };
    tile.outline(size::CARD_RADIUS, 2.0, move || feel.key()).child(col().click_through().fill().radius(size::CARD_RADIUS).border(1.0, edge))
}

/// The picture a call read, in its row.
pub(crate) fn tool_picture(cx: &Cx, image: Signal<Snapshot>, name: impl Fn() -> String + Clone + 'static) -> El {
    let app = cx.app;
    anew(col().pad_each(24.0, 4.0, 0.0, 6.0).align(Align::Start), image, move |now| {
        let Snapshot::Here(found) = now else { return col() };
        let (name, label, title) = (name.clone(), name.clone(), name.clone());
        let show = found.clone();
        let button = item_button(Kind::Tile, false, move || view(app, &name(), show.clone()), |feel| {
            let (w, h) = within(found.size().unwrap_or((320, 160)), (320.0, 160.0));
            vec![tile_edge(col().radius(size::CARD_RADIUS).clip().bg(|| tokens().card).child(hayai::image(found).fit(Fit::Contain).size(w, h).semantics(|s| s.hidden = true)), feel)]
        });
        button.radius(size::CARD_RADIUS).play(EASE.from(Motion::NONE.opacity(0.0).up(4.0), BASE)).cursor(Cursor::Hand);
        button.label(move || format!("Open {}", label())).title(title)
    })
}

/// Tiles the board shows before a "+N" opens the rest.
const BOARD_TILES: usize = 8;

/// The images a turn looked at, under its reply.
pub(crate) fn board(cx: &Cx, images: Signal<Vec<BoardImage>>) -> El {
    let all = signal(false);
    // A paired computer may not share its files. That doesn't say an image is gone, so it gets no tile.
    let withheld = signal(Vec::<String>::new());
    let listed = memo(move || withheld.with(|withheld| images.with(|images| images.iter().filter(|image| !withheld.contains(&image.id)).cloned().collect::<Vec<_>>())));
    let most = move |count: usize| if all.get() || count <= BOARD_TILES { count } else { BOARD_TILES - 1 };
    let hidden = memo(move || listed.with(|listed| listed.len() - most(listed.len())));
    let me = cx.clone();
    let tiles = row().wrap().gap(8.0).each(move || listed.with(|listed| listed[..most(listed.len())].to_vec()), |image| image.path.clone(), move |image| tile(&me, &image.peek(), withheld));
    let more = move || {
        item_button(Kind::Tile, false, move || all.set(true), |feel| vec![
            row().size(120.0, 90.0).center().radius(size::CARD_RADIUS).bg(|| tokens().well)
                .child(words(move || format!("+{}", hidden.get()), LINE).color(move || if feel.hover() { foreground() } else { muted() }))
                .outline(size::CARD_RADIUS, 2.0, move || feel.key()),
        ]).radius(size::CARD_RADIUS).label(move || format!("Show {} more {}", hidden.get(), if hidden.get() == 1 { "image" } else { "images" })).title("Show all images")
    };
    col().child_if(move || listed.with(|listed| !listed.is_empty()), move || {
        col().pad_each(0.0, 12.0, 0.0, 0.0).role(Role::Group).label("Images in this turn").child(tiles.child_if(move || hidden.get() > 0, more))
    })
}

fn tile(cx: &Cx, image: &BoardImage, withheld: Signal<Vec<String>>) -> El {
    let path = image.path.clone();
    let now = snapshot(cx, &image.id, signal(Some(path.clone())));
    let base = cx.base;
    let name = memo(move || base.with(|base| short_path(&path, base)));
    let (app, local, id) = (cx.app, cx.is(|facts| facts.local), image.id.clone());
    let broken = signal(false);
    effect(move || if !local && now.get() == Snapshot::Missing {
        withheld.update(|all| if !all.contains(&id) { all.push(id.clone()) });
    });
    let shown = memo(move || if broken.get() { Snapshot::Missing } else { now.get() });
    let blank = || row().size(120.0, 90.0).center().shrink(0.0).radius(size::CARD_RADIUS).bg(|| tokens().card);
    anew(row().shrink(0.0), shown, move |shown| match shown {
        Snapshot::Loading => blank().border(1.0, || tokens().border),
        Snapshot::Missing => blank().border(1.0, || tokens().border).role(Role::Image)
            .label(move || format!("{}, no longer available", name.get())).title(move || format!("{} is no longer available", name.get()))
            .child(marks::sad_klein_mark(46.0).color(|| klein_look::fade(muted(), 0.7))),
        Snapshot::Here(found) => {
            let show = found.clone();
            item_button(Kind::Tile, false, move || view(app, &name.peek(), show.clone()), |feel| {
                let drawn = hayai::image(found).fit(Fit::Contain).size(120.0, 90.0).semantics(|s| s.hidden = true).on_load(move |loaded| if loaded.is_err() { broken.set(true) });
                vec![tile_edge(blank().clip().child(drawn.play(EASE.from(Motion::NONE.opacity(0.0).up(4.0), BASE))), feel)]
            }).radius(size::CARD_RADIUS).label(move || format!("Open {}", name.get())).title(name)
        }
    })
}

/// An image at full size, over everything; a click or Escape puts it away.
pub(crate) fn view(app: App, name: &str, image: Picture) {
    let me = Rc::new(Cell::new(None::<Overlay>));
    let close = {
        let me = me.clone();
        move || if let Some(open) = me.get() { open.close() }
    };
    app.modals.update(|open| *open += 1);
    let name = name.to_owned();
    let open = overlay(Anchor::Window).within(Align::Stretch, Align::Stretch).margin(0.0).modal(Color::CLEAR).motion(Some(Motion::FADE))
        .on_close(move || app.modals.update(|open| *open = open.saturating_sub(1)))
        .open(move || {
            let window = window_size(this_window());
            let quiet = rgb(0xC9C9CD);
            let size_of = image.size();
            let drawn = hayai::image(image).fit(Fit::Contain).radius(size::RADIUS_MD).role(Role::Image).label(name.clone());
            effect(move || {
                let (w, h) = window.get();
                let (w, h) = within(size_of.unwrap_or((1200, 800)), (w - 48.0, h - 96.0));
                drawn.size(w, h);
            });
            let cross = IconButton::new("Close image", icons::X).size(Size::Sm).over_image().autofocus(true).on_click(close.clone()).el();
            col().fill().center().gap(12.0).pad(24.0, 24.0).bg(rgb(0).a(0.78)).cursor(Cursor::Hand).on_click(close).role(Role::Dialog).label(name.clone()).children([
                drawn,
                row().align(Align::Center).gap(6.0).children([words(name, Type::META).color(quiet).one_line().min_w(0.0), cross]),
            ])
        });
    me.set(Some(open));
}

/// What a turn's work showed: pages, pictures and films, and the sites it put online.
pub(crate) fn shown_board(cx: &Cx, all: Signal<Vec<ShownViz>>) -> El {
    let me = cx.clone();
    col().child_if(move || all.with(|all| !all.is_empty()), move || {
        let cx = me.clone();
        col().gap(16.0).pad_each(0.0, 14.0, 0.0, 0.0).each(all, |viz| viz.id.clone(), move |viz| {
            let first = viz.peek();
            if first.site.is_some() {
                return site(cx.app, memo(move || viz.with(|viz| viz.site.clone().expect("a site stays one"))));
            }
            // A web address loads from anywhere.
            let there = first.media.as_ref().is_none_or(|media| media.source.starts_with("klein-media:"));
            let remote = cx.facts.with(|facts| (!facts.local).then(|| facts.chat_id.clone()).flatten()).filter(|_| there);
            let (app, tab) = (cx.app, cx.id.clone());
            let build = {
                let first = first.clone();
                move || if first.media.is_some() { media(app, &tab, &first) } else { klein_web::visualization(app, &tab, &first.id) }
            };
            match remote {
                Some(chat) => fetched(app, &chat, &first, build),
                None => build(),
            }
        })
    })
}

/// Draws what it is given once that has been fetched from the chat's computer.
fn fetched(app: App, chat: &str, viz: &ShownViz, build: impl Fn() -> El + 'static) -> El {
    #[derive(Clone, Copy, PartialEq)]
    enum Now {
        Loading,
        Ready,
        Missing,
    }
    let now = signal(Now::Loading);
    let (chat, id, title) = (chat.to_owned(), viz.id.clone(), viz.title.clone());
    let ask: Rc<dyn Fn()> = Rc::new(move || {
        now.set(Now::Loading);
        app.load_remote_media(&chat, &id).then(move |ready| now.set(if ready == Ok(true) { Now::Ready } else { Now::Missing }));
    });
    ask();
    anew(col(), now, move |state| match state {
        Now::Ready => build(),
        Now::Loading => words(format!("Loading {title}…"), Type::META).color(muted).live(Say::Polite),
        Now::Missing => {
            let ask = ask.clone();
            row().wrap().gap(4.0).live(Say::Polite).children([
                words(format!("{title} couldn’t be loaded from the computer this chat runs on."), Type::META).color(muted),
                Button::new("Try again").variant(klein_kit::Variant::Link).size(Size::Sm).on_click(move || ask()).el(),
            ])
        }
    })
}

fn media(app: App, tab: &Rc<str>, viz: &ShownViz) -> El {
    let Some(media) = viz.media.clone() else { return col() };
    let (title, id) = (viz.title.clone(), viz.id.clone());
    let failed = signal(false);
    let body = match klein_prose::data_picture(&media.source).filter(|_| !media.video) {
        Some(found) => {
            let (name, show) = (title.clone(), found.clone());
            item_button(Kind::Tile, false, move || view(app, &name, show.clone()), |feel| {
                let (w, h) = within(found.size().unwrap_or((736, 480)), (736.0, 560.0));
                let drawn = hayai::image(found).radius(size::RADIUS_LG).size(w, h).on_load(move |loaded| if loaded.is_err() { failed.set(true) });
                vec![col().child(drawn).child(col().click_through().fill().radius(size::RADIUS_LG).border(1.0, || tokens().image_edge)).outline(size::RADIUS_LG, 1.0, move || feel.key())]
            }).align_self(Align::Start).label(format!("Enlarge {title}"))
        }
        // Films, and pictures from elsewhere, are shown as a page.
        None => klein_web::visualization(app, tab, &id),
    };
    let said = media.caption;
    let all = col().pad(0.0, 12.0).role(Role::Group).label(title.clone()).child(col().pad_each(0.0, 0.0, 0.0, 8.0).child(words(title, Type::UI).color(foreground)));
    all.child_if(move || !failed.get(), move || body);
    all.child_if(failed, || words("This media could not be loaded. The source may be unavailable or its format unsupported.", Type::META).color(muted).live(Say::Polite));
    if !said.is_empty() {
        all.child(col().pad_each(0.0, 8.0, 0.0, 0.0).child(words(said, Type::META).color(muted)));
    }
    all
}

pub(crate) fn host_label(host: &SiteHost) -> String {
    match host {
        SiteHost::Cloudflare => "Cloudflare Pages",
        SiteHost::Github => "GitHub Pages",
        SiteHost::Tailnet => "Tailscale, your devices",
        SiteHost::Funnel => "Tailscale Funnel",
        SiteHost::Unknown(name) => name,
    }.to_owned()
}

/// A site an agent put online, as it is now.
fn site(app: App, shown: Signal<ShownSite>) -> El {
    app.load_sites();
    let current = memo(move || {
        let id = shown.with(|site| site.id.clone());
        app.sites.with(|sites| sites.as_ref().map(|sites| sites.iter().find(|site| site.id == id).cloned()))
    });
    // Gone from the list once it's unpublished; while the list loads, as the reply left it.
    let gone = memo(move || current.with(|now| matches!(now, Some(None))));
    let of = move |f: &dyn Fn(&klein_wire::SiteSummary) -> String, or: &dyn Fn(&ShownSite) -> String| current.with(|now| match now {
        Some(Some(site)) => f(site),
        _ => shown.with(or),
    });
    let title = memo(move || of(&|site| site.title.clone(), &|site| site.title.clone()));
    let url = memo(move || of(&|site| site.url.clone(), &|site| site.url.clone()));
    let host = memo(move || of(&|site| host_label(&site.host), &|site| host_label(&site.host)));
    let locked = memo(move || current.with(|now| match now {
        Some(Some(site)) => site.access == SiteAccess::Password,
        _ => shown.with(|site| site.access == SiteAccess::Password),
    }));
    let kept = memo(move || current.with(|now| matches!(now, Some(Some(site)) if site.password_kept == Some(true))));
    let icon = move |locked: bool| glyph(if locked { icons::LOCK } else { icons::GLOBE });
    let meta = move || {
        let address = item_button(Kind::Inline, false, move || request(Request::OpenUrl(url.peek())), |feel| {
            let ink = soft(move || if feel.hover() { foreground() } else { muted() });
            vec![klein_kit::underlined(move || url.with(|url| url.trim_start_matches("https://").trim_end_matches('/').to_owned()), Type::META, ink, 2.0, move || feel.hover())]
        });
        address.role(Role::Link).title(url).min_w(0.0).shrink(1.0);
        row().gap(14.0).min_w(0.0).children([
            address,
            words(host, Type::META).color(muted).one_line().shrink(0.0),
            words(move || if locked.get() { "Password" } else { "Public" }.to_owned(), Type::META).color(muted).one_line().shrink(0.0),
        ])
    };
    let actions = move || row().align(Align::Center).gap(2.0).shrink(0.0)
        .child_if(kept, move || CopyButton::later("Copy password", move |done| {
            app.sites_password(&shown.with(|site| site.id.clone())).then(move |password| done(password.ok().flatten()));
        }).icon(icons::KEY_ROUND).el())
        .child(CopyButton::new("Copy link", move || Some(url.peek())).el())
        .child(row().pad_each(4.0, 0.0, 0.0, 0.0).child(Button::new("Open").size(Size::Sm).trail(|ink| klein_look::icon(icons::EXTERNAL_LINK, 12.0).color(ink)).on_click(move || request(Request::OpenUrl(url.peek()))).el().role(Role::Link)));
    row().align(Align::Center).gap(10.0).pad_each(16.0, 12.0, 12.0, 12.0).radius(size::CARD_RADIUS).bg(|| tokens().card).role(Role::Group).label(title).children([
        row().size(20.0, 20.0).center().shrink(0.0).swap(locked, icon),
        col().grow().gap(1.0).min_w(0.0).children([
            words(title, Type::UI.weight(size::MEDIUM)).color(move || if gone.get() { muted() } else { foreground() }).one_line(),
            row().min_w(0.0).swap(gone, move |gone| if gone { words("Unpublished", Type::META).color(muted) } else { meta() }),
        ]),
    ]).child_if(move || !gone.get(), actions)
}
