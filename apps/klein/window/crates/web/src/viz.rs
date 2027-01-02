//! What a chat shows alongside the assistant’s words: visualizations and media (visualizations.tsx, viz-frames.ts) and the card of a site
//! (sites.tsx).

use std::cell::RefCell;
use std::collections::HashMap;
use std::rc::Rc;
use std::sync::Arc;

use hayai::*;
use klein_app::{App, SurfaceKind};
use klein_kit::{Button, CopyButton, IconButton, Size, Tip, Variant, fading};
use klein_look::motion::{self, Moves};
use klein_look::surface::Surfaces;
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_model::items::TimelineItem;
use klein_model::shared::sites::{ShownSite, site_host_label};
use klein_model::shared::visualizations::{ShownMedia, ShownViz, shown_viz, viz_snapshot_url};
use klein_model::tab::Tab;
use klein_wire::{SiteAccess, SiteHost};
use serde_json::{Value, json};

use crate::page::Page;
use crate::theme::viz_theme;

/// Tall enough for a dashboard; past it the frame scrolls inside.
const MAX_HEIGHT: f32 = 1400.0;
const MIN_HEIGHT: f32 = 24.0;
/// Until it has said how high it is.
const FIRST_HEIGHT: f32 = 160.0;

fn meta() -> Type {
    Type::new(size::TEXT_META, 20.0)
}

/// What one step of a turn showed, by the id of its timeline item or its own.
pub fn visualization(app: App, tab: &str, item: &str) -> El {
    let (tab, item) = (tab.to_owned(), item.to_owned());
    let of = tab.clone();
    let shown = memo(move || {
        let tabs = app.tabs.get();
        tabs.iter().find(|tab| tab.id == of).and_then(|tab| find(tab, &item))
    });
    col().dynamic(move || shown.get().iter().map(|viz| shown_item(app, &tab, viz)).collect())
}

fn find(tab: &Tab, id: &str) -> Option<ShownViz> {
    fn step(item: &TimelineItem, id: &str) -> Option<ShownViz> {
        match item {
            TimelineItem::Subagent(agent) => agent.items.iter().find_map(|item| step(item, id)),
            TimelineItem::Tool(tool) => {
                let viz = shown_viz(&tool.input, &tool.output);
                viz.filter(|viz| tool.id == id || viz.id == id)
            }
            _ => None,
        }
    }
    tab.items.iter().find_map(|item| step(item, id))
}

/// A standalone collection of visualizations.
pub fn viz_board(app: App, tab: &str, shown: &[ShownViz]) -> El {
    col().gap(16.0).pad_each(0.0, 14.0, 0.0, 0.0).children(shown.iter().map(|viz| shown_item(app, tab, viz)))
}

/// Render a known tool result directly, including the fetch for a paired computer.
pub fn shown_item(app: App, tab: &str, viz: &ShownViz) -> El {
    if let Some(site) = &viz.site {
        return site_card(app, site);
    }
    let now = app.tab_now(tab);
    let remote = now.filter(|tab| !tab.local).and_then(|tab| tab.chat_id.clone());
    let (tab, shown) = (tab.to_owned(), viz.clone());
    let build = move || match &shown.media {
        Some(media) => media_card(app, &shown.title, media),
        None => viz_figure(app, &tab, &viz_snapshot_url(&shown.id), &shown.title, shown.wide),
    };
    // A web address loads from anywhere.
    let on_computer = viz.media.as_ref().is_none_or(|media| media.source.starts_with("klein-media:"));
    match remote.filter(|_| on_computer) {
        Some(chat) => fetched(app, chat, viz, build),
        None => build(),
    }
}

/// What it builds, once what that shows has been fetched from the chat's computer.
fn fetched(app: App, chat: String, viz: &ShownViz, build: impl Fn() -> El + 'static) -> El {
    let (ready, attempt) = (signal(None::<bool>), signal(0));
    let id = viz.id.clone();
    effect(move || {
        let now = attempt.get();
        untrack(|| {
            ready.set(None);
            app.load_remote_media(&chat, &id).then(move |answer| {
                if attempt.peek() == now {
                    ready.set(Some(answer.unwrap_or(false)));
                }
            });
        });
    });
    let title = viz.title.clone();
    col().swap(ready, move |now| match now {
        Some(true) => build(),
        None => elsewhere(format!("Loading {title}\u{2026}")),
        Some(false) => {
            let again = Button::new("Try again").size(Size::Sm).variant(Variant::Link).on_click(move || attempt.update(|n| *n += 1));
            row().wrap().gap_xy(4.0, 0.0).align(Align::Center).role(Role::Status).children([
                words(format!("{title} couldn\u{2019}t be loaded from the computer this chat runs on."), meta()).color(|| tokens().muted).shrink(1.0),
                again.el(),
            ])
        }
    })
}

fn elsewhere(note: String) -> El {
    words(note, meta()).color(|| tokens().muted).role(Role::Status)
}

thread_local! {
    /// Frames that are in the window now, by their surface's id: the same one shown twice needs two pages.
    static SHOWN: RefCell<HashMap<String, u32>> = RefCell::default();
}

/// An id that is the same when the chat scrolls back to a frame, so the service still has its page.
fn frame_id(tab: &str, src: &str) -> String {
    let id = SHOWN.with(|shown| {
        let mut shown = shown.borrow_mut();
        let mut id = format!("viz:{tab}:{src}");
        let mut next = 1;
        while shown.contains_key(&id) {
            next += 1;
            id = format!("viz:{tab}:{src}#{next}");
        }
        shown.insert(id.clone(), next);
        id
    });
    let own = id.clone();
    on_cleanup(move || _ = SHOWN.try_with(|shown| shown.borrow_mut().remove(&own)));
    id
}

/// A visualization's frame, by its `klein-viz:` URL. Markdown shows Codex's references with it too.
pub fn viz_figure(app: App, tab: &str, src: &str, title: &str, _wide: bool) -> El {
    let page = Page::new(app, frame_id(tab, src), SurfaceKind::Visualization(src.to_owned()));
    let (height, loading, missing) = (signal(FIRST_HEIGHT), signal(true), signal(false));
    let (own, key, tab) = (page.clone(), src.to_owned(), tab.to_owned());
    page.on_message(move |said| match said["type"].as_str().unwrap_or_default() {
        "ready" => {
            let own = own.clone();
            app.viz_state(&key).then(move |state| {
                own.message(json!({ "type": "init", "theme": untrack(viz_theme), "state": state.unwrap_or(Value::Null) }));
            });
        }
        "size" => {
            height.set((said["height"].as_f64().unwrap_or(0.0) as f32).ceil().clamp(MIN_HEIGHT, MAX_HEIGHT));
            loading.set(false);
        }
        "state" => drop(app.set_viz_state(&key, &said["state"])),
        "followup" => {
            if let Some(prompt) = said["prompt"].as_str().map(str::trim).filter(|prompt| !prompt.is_empty()) {
                app.refer_to(&tab, prompt);
            }
        }
        // Its file is gone, or never was on this machine.
        "missing" => missing.set(true),
        _ => {}
    });
    follow_theme(&page);
    let error = page.error();
    let gone = memo(move || missing.get() || error.get().is_some() && loading.get());
    let title = title.to_owned();
    col().swap(gone, move |gone| {
        if gone {
            let name = if title.is_empty() { "A visualization" } else { &title };
            return elsewhere(format!("{name} isn't available any more."));
        }
        figure(&page, &title, height, loading)
    })
}

/// A theme that changes reaches the page as it happens.
pub fn follow_theme(page: &Page) {
    let (own, last) = (page.clone(), RefCell::new(untrack(viz_theme)));
    effect(move || {
        let theme = viz_theme();
        if *last.borrow() != theme {
            own.message(json!({ "type": "theme", "theme": theme }));
            last.replace(theme);
        }
    });
}

fn figure(page: &Page, title: &str, height: Signal<f32>, loading: Signal<bool>) -> El {
    let frame = page.view(title.to_owned(), signal(true), move || height.get() >= MAX_HEIGHT).h(height).radius(size::RADIUS_LG);
    let wait = move |on: bool| {
        let bar = col().fill();
        if on { bar.radius(size::RADIUS_LG).bg(|| tokens().faint).breathe(1.4) } else { bar }
    };
    let figure = col().children([frame, col().fill().click_through().swap(loading, wait)]);
    let (over, page, name) = (figure.hovered(), page.clone(), title.to_owned());
    let button = signal(None::<El>);
    let open = move || expand(&page, &name, height, button.peek());
    let expand = expand_button(format!("Open {title} full size"), "Open full size", icons::MAXIMIZE2, move || over.get(), open);
    button.set(Some(expand));
    figure.child(expand)
}

fn expand_button(name: String, tip: &'static str, glyph: icons::Icon, seen: impl Fn() -> bool + 'static, act: impl Fn() + 'static) -> El {
    let button = col().center().size(28.0, 28.0).radius(size::RADIUS_SM).pin(None, Some(8.0), Some(8.0), None);
    let (over, key) = (button.hovered(), button.focused_by_key());
    let ink = fading(move || if over.get() { tokens().foreground } else { tokens().muted });
    button.bg(|| tokens().popover).cast(|t| t.popover_shadow);
    button.opacity(motion::eased(move || if seen() || key.get() { 1.0 } else { 0.0 }, motion::FAST, motion::EASE_CSS));
    button.child(icon(glyph, 14.0).color(ink)).cursor(Cursor::Hand).focus_ring(false).on_click(act).focusable();
    button.role(Role::Button).label(name).title(tip).outline(size::RADIUS_SM, 1.0, move || key.get())
}

/// Lays it over the window. The page moves there as it is, with whatever the user has set in it.
fn expand(page: &Page, title: &str, height: Signal<f32>, from: Option<El>) {
    let close = Rc::new(std::cell::Cell::new(None::<Overlay>));
    let (shut, own) = (close.clone(), page.clone());
    let title = title.to_owned();
    let back = move || if let Some(from) = from.filter(|from| from.window().is_some()) { _ = from.focus(); };
    let place = overlay(Anchor::Window).within(Align::Stretch, Align::Stretch).margin(0.0).modal(untrack(tokens).overlay).motion(None);
    let now = place.on_close(back).open(move || {
        let act = { let shut = shut.clone(); move || if let Some(now) = shut.get() { now.close() } };
        let beside = act.clone();
        let panel = col().pad(16.0, 16.0).radius(size::RADIUS_LG).bg(|| tokens().background);
        panel.cast(|t| [Shadow { color: t.border, x: 0.0, y: 0.0, blur: 0.0, spread: 1.0 }, t.elevation_4[0], t.elevation_4[1]]);
        // The page can reflow at the wider size. Only a page taller than the available space needs to scroll.
        let high = window_high();
        let room = move || (high.get() - 96.0).max(MIN_HEIGHT);
        let view = own.view(title.clone(), signal(true), move || height.get() >= room() || height.get() >= MAX_HEIGHT)
            .h(move || height.get().min(room())).radius(size::RADIUS_LG);
        let button = expand_button(format!("Close {title}"), "Close  Esc", icons::X, || true, act).autofocus();
        panel.role(Role::Dialog).label(title).on_event(|event| matches!(event, Event::Down(_))).children([view, button]);
        // A press beside it closes it, as it does any popover.
        let all = col().fill().keep_focus().on_event(move |event| {
            let down = matches!(event, Event::Down(_));
            if down {
                beside();
            }
            down
        });
        col().fill().pad(32.0, 32.0).justify(Justify::Center).children([all, panel])
    });
    close.set(Some(now));
}

// ---- Media ----

fn media_card(app: App, title: &str, media: &ShownMedia) -> El {
    let failed = signal(false);
    let (name, source, video) = (title.to_owned(), media.source.clone(), media.video);
    let shown = col().swap(failed, move |gone| {
        if gone {
            return note("This media could not be loaded. The source may be unavailable or its format unsupported.".to_owned()).role(Role::Status);
        }
        if video { film(app, &name, &source, failed) } else { picture_button(app, &name, &source, failed) }
    });
    let card = col().role(Role::Group).label(title.to_owned());
    card.child(col().pad_each(0.0, 0.0, 0.0, 8.0).child(words(title.to_owned(), Type::new(size::TEXT_UI, 20.0)).color(|| tokens().foreground)));
    card.child(shown);
    if !media.caption.is_empty() {
        card.child(note(media.caption.clone()));
    }
    card
}

/// The service plays it, with the browser's own controls.
fn film(app: App, title: &str, source: &str, failed: Signal<bool>) -> El {
    let page = Page::new(app, frame_id("video", source), SurfaceKind::Video(source.to_owned()));
    let natural = signal(None);
    page.on_message(move |said| match said["type"].as_str().unwrap_or_default() {
        "size" => {
            if let (Some(w), Some(h)) = (said["width"].as_u64(), said["height"].as_u64())
                && w > 0 && h > 0
            {
                natural.set(Some((w as f32, h as f32)));
            }
        }
        "missing" => failed.set(true),
        _ => {}
    });
    let error = page.error();
    effect(move || if error.get().is_some() { failed.set(true); });
    let all = col().align(Align::Start);
    let (room, high) = (all.measured(), window_high());
    let size = memo(move || {
        let available = room.get().0;
        natural.get().map_or((available, 150.0), |dimensions| fit(dimensions, available, high.get()))
    });
    let view = page.view(title.to_owned(), signal(true), || false)
        .w(move || size.get().0).h(move || size.get().1).radius(size::RADIUS_LG).bg(rgb(0x000000));
    all.child(view.child(image_edge()))
}

/// Fit the frame itself to the content, leaving the rest of the row to the conversation.
fn fit((width, height): (f32, f32), room: f32, window: f32) -> (f32, f32) {
    let k = (room / width).min(window * 0.7 / height).min(1.0);
    (width * k, height * k)
}

/// `outline: 1px solid var(--image-edge)`, just inside of it.
fn image_edge() -> El {
    col().fill().click_through().radius(size::RADIUS_LG).border(1.0, || tokens().image_edge)
}

fn window_high() -> Signal<f32> {
    let size = window_size(this_window());
    memo(move || size.get().1)
}

fn picture_button(app: App, title: &str, source: &str, failed: Signal<bool>) -> El {
    let all = col();
    let room = all.measured();
    let (bytes, natural) = (signal(None::<klein_wire::Bytes>), signal(None::<(u32, u32)>));
    app.read_media(source).then(move |answer| match answer {
        Ok(read) => bytes.set(Some(read)),
        Err(_) => failed.set(true),
    });
    let (name, high) = (title.to_owned(), window_high());
    all.align(Align::Start).dynamic(move || {
        let Some(read) = bytes.get() else { return Vec::new() };
        let shown = picture(read.to_vec());
        let size = memo(move || {
            let (wide, tall) = natural.get().unwrap_or((1, 1));
            fit((wide as f32, tall as f32), room.get().0, high.get())
        });
        let of = shown.clone();
        let loaded = move |answer: &Result<(u32, u32), String>| match answer {
            Ok(size) => natural.set(Some(*size)),
            Err(_) => failed.set(true),
        };
        let drawn = image(move || of.clone()).fit(Fit::Fill).w(move || size.get().0).h(move || size.get().1).radius(size::RADIUS_LG).label(name.clone()).on_load(loaded);
        let button = col().shrink(0.0).radius(size::RADIUS_LG).children([drawn, image_edge()]);
        let (own, key) = (name.clone(), button.focused_by_key());
        button.role(Role::Button).label(format!("Enlarge {name}")).cursor(Cursor::ZoomIn).focusable().focus_ring(false);
        button.on_click(move || image_viewer(app, &own, shown.clone()));
        vec![button.outline(size::RADIUS_LG, 1.0, move || key.get())]
    })
}

/// An image at full size, over everything (image-viewer.tsx); a click or Escape puts it away.
pub fn image_viewer(app: App, name: &str, shown: Picture) {
    let (grey, name) = (rgb(0xC9C9CD), name.to_owned());
    let now = Rc::new(std::cell::Cell::new(None::<Overlay>));
    let own = now.clone();
    let close = move || if let Some(now) = own.get() { now.close() };
    app.modals.update(|open| *open += 1);
    let place = overlay(Anchor::Window).within(Align::Stretch, Align::Stretch).margin(0.0).modal(rgb(0x000000).a(0.78)).motion(None);
    let opened = place.on_close(move || app.modals.update(|open| *open = open.saturating_sub(1))).open(move || {
        let all = col().fill().pad(24.0, 24.0).gap(12.0).center().cursor(Cursor::ZoomOut).appear(motion::Appear::In, motion::SLOW);
        let room = all.measured();
        let natural = signal(shown.size().unwrap_or((1, 1)));
        let size = memo(move || {
            let ((wide, tall), (w, h)) = (natural.get(), room.get());
            let (wide, tall) = (wide as f32, tall as f32);
            let k = ((w - 48.0) / wide).min((h - 96.0) / tall).clamp(0.0, 1.0);
            (wide * k, tall * k)
        });
        let of = shown.clone();
        let drawn = image(move || of.clone()).fit(Fit::Contain).w(move || size.get().0).h(move || size.get().1).radius(size::RADIUS_MD).label(name.clone());
        drawn.on_load(move |answer| if let Ok(size) = answer { natural.set(*size); });
        let shut = IconButton::new("Close image", icons::X).size(Size::Sm).over_image().autofocus(true).on_click(close.clone()).el();
        let caption = row().align(Align::Center).gap(6.0).children([words(name.clone(), meta()).color(grey).one_line().shrink(1.0).min_w(0.0), shut]);
        all.role(Role::Dialog).label(name.clone()).semantics(|s| s.modal = true).on_click(close).children([drawn, caption])
    });
    now.set(Some(opened));
}

fn note(s: String) -> El {
    col().pad_each(0.0, 8.0, 0.0, 0.0).child(words(s, meta()).color(|| tokens().muted))
}

/// A card of a site a turn published: where it is, who can open it, and the link.
pub fn site_card(app: App, site: &ShownSite) -> El {
    app.load_sites();
    let site = Arc::new(site.clone());
    let of = site.clone();
    let now = memo(move || app.sites.get().map(|all| all.iter().find(|entry| entry.id == of.id).cloned()));
    let kept = site.clone();
    row().dynamic(move || {
        let (now, site) = (now.get(), &kept);
        // Gone from the list once it's unpublished; while the list loads, as the reply left it.
        let gone = matches!(now, Some(None));
        let current = now.flatten();
        let title = current.as_ref().map_or(&site.title, |now| &now.title).clone();
        let url = current.as_ref().map_or(&site.url, |now| &now.url).clone();
        let access = current.as_ref().map_or(&site.access, |now| &now.access).clone();
        let host = current.as_ref().map_or(&site.host, |now| &now.host).clone();
        let locked = access == SiteAccess::Password;
        let card = row().grow().align(Align::Center).gap(10.0).pad_each(16.0, 12.0, 12.0, 12.0).radius(size::CARD_RADIUS).bg(|| tokens().card).role(Role::Group).label(title.clone());
        card.child(icon(if locked { icons::LOCK } else { icons::GLOBE }, 14.0).color(|| tokens().muted).shrink(0.0));
        let quiet = |s: String| words(s, meta()).color(|| tokens().muted).one_line();
        let about = if gone {
            row().child(quiet("Unpublished".to_owned()))
        } else {
            let name = url.strip_prefix("https://").unwrap_or(&url);
            let link = row().shrink(1.0).min_w(0.0);
            let (over, key, to) = (link.hovered(), link.focused_by_key(), url.clone());
            let ink = signal(Color::CLEAR);
            effect(move || ink.set(if over.get() { tokens().foreground } else { tokens().muted }));
            link.child(klein_kit::underlined(name.strip_suffix('/').unwrap_or(name).to_owned(), meta(), fading(move || ink.get()), 2.0, move || over.get() || key.get()).shrink(1.0).min_w(0.0));
            link.role(Role::Link).label(name.strip_suffix('/').unwrap_or(name).to_owned()).title(url.clone()).cursor(Cursor::Hand).focusable().focus_ring(false).on_click(move || klein_kit::open_link(&to));
            // The dots between are only room in Klein.
            row().wrap().gap_xy(16.0, 2.0).min_w(0.0).children([link, quiet(host_label(&host)), quiet(if locked { "Password" } else { "Public" }.to_owned())])
        };
        let heading = words(title, Type::new(size::TEXT_UI, 20.0).weight(size::MEDIUM)).one_line().color(move || if gone { tokens().muted } else { tokens().foreground });
        card.child(col().grow().shrink(1.0).min_w(0.0).gap(1.0).children([heading, about]));
        if !gone {
            let actions = row().align(Align::Center).gap(2.0).shrink(0.0);
            if current.as_ref().is_some_and(|now| now.password_kept == Some(true)) {
                let id = site.id.clone();
                let ask = move |done: klein_kit::Copied| app.sites_password(&id).then(move |password| done(password.ok().flatten()));
                actions.child(CopyButton::later("Copy password", ask).icon(icons::KEY_ROUND).el());
            }
            let to = url.clone();
            actions.child(CopyButton::new("Copy link", move || Some(to.clone())).el());
            let open = Button::new("Open").size(Size::Sm).trail(|ink| icon(icons::EXTERNAL_LINK, 12.0).color(ink)).link_to(url).el();
            actions.child(row().pad_each(4.0, 0.0, 0.0, 0.0).child(open));
            card.child(actions);
        }
        vec![card]
    })
}

fn host_label(host: &SiteHost) -> String {
    match host {
        SiteHost::Tailnet => "Tailscale, your devices".to_owned(),
        SiteHost::Funnel => "Tailscale Funnel".to_owned(),
        host => site_host_label(host).to_owned(),
    }
}
