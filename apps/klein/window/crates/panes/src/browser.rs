//! A Browser tab (panel-browser.tsx): an address bar over a page the service draws.

use std::cell::Cell;

use hayai::*;
use klein_app::{App, SurfaceKind};
use klein_kit::{IconButton, Size, TextField, fading};
use klein_look::motion::EASE;
use klein_look::{Type, icon, icons, size, tokens, words};
use klein_model::panel_surfaces::{PanelAction, Surface};
use klein_web::Page;
use klein_wire::PanelBrowserAction;

use crate::documents::PANEL_X;

const BLANK: &str = "about:blank";

/// The address as the bar shows it while nobody types in it.
fn shown_address(url: &str) -> String {
    if url == BLANK { String::new() } else { url.to_owned() }
}

pub fn browser(app: App, id: &str) -> El {
    let url = untrack(|| {
        app.active_panel.peek().surfaces.iter().find_map(|surface| match surface {
            Surface::Browser { id: own, url, .. } if own == id => Some(url.clone()),
            _ => None,
        })
    });
    let url = url.unwrap_or_else(|| BLANK.to_owned());
    let (tab, own) = (app.active_tab.peek().map(|tab| tab.id.clone()), id.to_owned());
    let page = Page::new(app, id, SurfaceKind::Browser(url.clone()));
    let (state, error) = (page.state(), page.error());
    effect(move || {
        // What the tab is called, and where it opens the next time.
        let Some(now) = state.get().filter(|now| now.url != BLANK || !now.title.is_empty()) else { return };
        untrack(|| app.panel_action(&PanelAction::BrowserMeta { id: own.clone(), url: now.url, title: now.title }, tab.as_deref()));
    });

    let of = move |part: fn(&klein_wire::PanelBrowserState) -> bool| memo(move || state.with(|now| now.as_ref().is_some_and(part)));
    let (back, forward) = (of(|now| now.can_go_back), of(|now| now.can_go_forward));
    let (loading, secure) = (of(|now| now.loading), of(|now| now.url.starts_with("https://")));
    let blank = memo(move || state.with(|now| now.as_ref().is_none_or(|now| now.url == BLANK)));

    let button = |action: PanelBrowserAction, name: &'static str, glyph: icons::Icon, can: Signal<bool>| {
        let page = page.clone();
        let button = IconButton::painted(name, move |ink| icon(glyph, 14.0).color(ink)).size(Size::Sm);
        button.disabled(move || !can.get()).on_click(move || page.act(action.clone(), None, |_| ())).el()
    };
    let again = {
        let page = page.clone();
        let name = move || if loading.get() { "Stop loading".to_owned() } else { "Reload".to_owned() };
        let glyph = move |ink: klein_kit::Ink| row().swap(loading, move |on| icon(if on { icons::X } else { icons::ROTATE_CW }, 14.0).color(ink));
        let act = move || page.act(if loading.peek() { PanelBrowserAction::Stop } else { PanelBrowserAction::Reload }, None, |_| ());
        let tip = move || if loading.get() { "Stop".to_owned() } else { "Reload".to_owned() };
        IconButton::painted(name, glyph).size(Size::Sm).tip(tip).disabled(blank).on_click(act).el()
    };
    let view = page.view(
        {
            let named = memo(move || state.with(|now| now.as_ref().map(|now| now.title.clone()).filter(|title| !title.is_empty())));
            move || named.get().unwrap_or_else(|| "Web page".to_owned())
        },
        signal(true),
        move || !blank.get(),
    );
    let bar = row().align(Align::Center).gap(2.0).h(44.0).shrink(0.0).pad_each(PANEL_X - 7.0, 4.0, 14.0, 8.0).children([
        button(PanelBrowserAction::Back, "Back", icons::ARROW_LEFT, back),
        button(PanelBrowserAction::Forward, "Forward", icons::ARROW_RIGHT, forward),
        again,
        address(&page, url, loading, secure, view),
        col().h(1.0).pin(Some(0.0), None, Some(0.0), Some(0.0)).bg(|| tokens().hairline),
    ]);
    let failed = memo(move || error.get().is_some());
    let why = move || {
        let line = words(move || error.get().unwrap_or_default(), Type::new(size::TEXT_META, 18.0).body()).color(|| tokens().rose).selectable();
        col().shrink(0.0).pad(PANEL_X, 6.0).role(Role::Status).live(Say::Polite).child(line)
    };
    // An empty page is white: the pane's own ground covers it.
    let cover = || {
        let says = words("Type an address or a search above.", Type::UI.body()).color(|| tokens().muted);
        col().fill().bg(|| tokens().background).pad(PANEL_X, 12.0).align(Align::Start).click_through().child(says)
    };
    let port = col().grow().min_h(0.0).bg(|| tokens().background).child(view.fill()).child(col().fill().click_through().child_if(blank, cover));
    col().fill().child(bar).child_if(failed, why).child(port)
}

fn address(page: &Page, first: String, loading: Signal<bool>, secure: Signal<bool>, view: El) -> El {
    let (state, error) = (page.state(), page.error());
    let (text, editing) = (signal(shown_address(&first)), signal(false));
    let go = page.clone();
    let submit = move |typed: &str| {
        error.set(None);
        go.act(PanelBrowserAction::Navigate, Some(typed), move |gone| {
            if gone {
                editing.set(false);
                view.focus();
            }
        });
    };
    let field = TextField::new(text).inline().label("Address").hint("Search or type a web address").plain_hint().on_submit(submit).on_change(move |_| editing.set(true));
    // A new blank tab is for typing an address.
    let field = if first == BLANK { field.autofocus() } else { field };
    let field = field.el().grow().min_w(0.0);
    let now = move || state.with(|now| now.as_ref().map(|now| shown_address(&now.url)));
    effect(move || {
        if let Some(url) = now().filter(|_| !editing.get()) {
            text.set(url);
        }
    });
    let (on, was) = (field.focused(), Cell::new(false));
    effect(move || {
        let on = on.get();
        if was.replace(on) != on {
            untrack(|| if on { _ = field.editing().select(0..text.peek().len()) } else { editing.set(false) });
        }
    });
    field.on_key(move |key| {
        let out = key.down && key.key == Key::Escape && editing.peek();
        if out {
            editing.set(false);
            text.set(untrack(now).unwrap_or_else(|| shown_address(&first)));
        }
        out
    });
    let ring = fading(move || if on.get() { tokens().exact.foreground.mix(0.24, tokens().exact.shade).into() } else { Color::CLEAR });
    let lead = row().shrink(0.0).swap(secure, |on| icon(if on { icons::LOCK } else { icons::GLOBE2 }, 12.0).color(|| tokens().muted));
    let bar = row().align(Align::Center).grow().min_w(0.0).gap(6.0).h(28.0).pad(10.0, 0.0).radius(size::RADIUS_MD).bg(|| tokens().well).border(1.0, ring).clip();
    let wide = bar.measured();
    let slide = move || {
        let long = wide.peek().0 * 0.3;
        let line = col().h(1.0).w(long).pin(Some(0.0), None, None, Some(0.0)).bg(|| tokens().computer_accent);
        if reduced_motion() {
            return line;
        }
        let at = |x: f32| Motion { x, ..Motion::NONE };
        line.play(EASE.along(Keys::from(at(-long)), 1.1, at(-long), at(long * 3.4)).forever())
    };
    row().grow().min_w(0.0).pad_each(8.0, 0.0, 4.0, 0.0).child(bar.children([lead, field]).child(col().fill().click_through().child_if(loading, slide)))
}
