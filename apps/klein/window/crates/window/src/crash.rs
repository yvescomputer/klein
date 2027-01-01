//! What a broken window shows: what went wrong, a way to try again, and the error to report.

use hayai::*;
use klein_app::App;
use klein_kit::{Button, Appearance, CopyButton, Size};
use klein_look::{Type, icon, icons, size, tokens, words};

pub fn crash_notice(title: &'static str, error: String, retry: impl Fn() + 'static) -> El {
    let card = col().w(520.0).max_w(Len::Part(1.0)).align(Align::Start).gap(4.0).children([
        icon(icons::TRIANGLE_ALERT, 16.0).color(|| tokens().muted),
        words(title, Type::new(size::TEXT_TITLE, 24.0).weight(size::MEDIUM)).color(|| tokens().foreground),
        words(error, Type::CODE).color(|| tokens().muted).selectable(),
        row().pad_each(0.0, 16.0, 0.0, 0.0).gap(8.0).children([
            Button::new("Try again").size(Size::Sm).icon(icons::ROTATE_CCW, 14.0).on_click(retry).el(),
            // The explanation stays on the screen, but what an agent or the system said never goes into a report.
            CopyButton::new("Copy summary", move || Some(format!("{title} (Error)"))).size(Size::Sm).appearance(Appearance::Both).el(),
        ]),
    ]);
    col().fill().center().pad_each(24.0, 0.0, 24.0, 90.0).child(card)
}

/// In place of the window while the workspace couldn't be loaded.
pub fn boot_crash(app: App) -> El {
    col().fill().role(Role::Alert).child(crash_notice("Klein couldn't load your workspace.", app.boot_error.peek().unwrap_or_default(), move || app.boot()))
}
