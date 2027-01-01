//! Settings, General: notifications, and what leaves this computer.

use crate::{ui::*, words::*};
use hayai::*;
use klein_app::App;
use klein_kit::*;
use klein_wire::{AnalyticsLinkAction, NotificationStyle};
use serde_json::json;

pub fn page(app: App) -> El {
    let style = move || app.settings.with(|s| if s.notifications { s.notification_style.as_str().to_string() } else { "off".into() });
    let styles = segmented([Segment::new("off".to_string(), "Off"), Segment::new("island".into(), "Island"), Segment::new("system".into(), "System")], style, false, move |to| {
        if to == "off" {
            put(app, "notifications", false);
        } else {
            put_all(app, &[("notifications", json!(true)), ("notificationStyle", json!(NotificationStyle::from(to.as_str())))]);
        }
    });
    col().children([
        settings_group([
            SettingsRow::new("Notifications").hint(NOTIFICATIONS_HINT).el(styles),
            when(move || app.settings.with(|s| s.notifications), move || SettingsRow::new("Notify when chats finish").divided().el(switch(app, "notifyFinished", |s| s.notify_finished))),
        ]),
        settings_subhead("Privacy and data"),
        settings_group([
            SettingsRow::new("Share usage data and check feature flags").hint(PRIVACY_HINT).more(PRIVACY_MORE).el(switch(app, "telemetryEnabled", |s| s.telemetry_enabled)),
            when(move || app.settings.with(|s| s.telemetry_enabled), move || link(app)),
            history(app),
        ]),
    ])
}

/// Counts several computers as one user, with a code that is copied from one to the other.
fn link(app: App) -> El {
    let (open, linked, busy, code, error) = (signal(false), signal(None::<bool>), signal(false), signal(String::new()), signal(String::new()));
    let alive = Alive::here();
    let manage = move |action: AnalyticsLinkAction, done: Box<dyn FnOnce(Option<String>)>| {
        error.set(String::new());
        busy.set(true);
        let (sent, joining, alive) = (code.peek().trim().to_string(), action == AnalyticsLinkAction::Join, alive.clone());
        app.analytics_link(&action, joining.then_some(sent.as_str())).then(move |answer| {
            if !alive.is() {
                return;
            }
            busy.set(false);
            done(match answer {
                Ok(a) if !a.available => {
                    linked.set(None);
                    error.set("Analytics are unavailable for this session.".into());
                    None
                }
                Ok(a) => {
                    linked.set(Some(a.linked));
                    code.set(String::new());
                    a.code
                }
                Err(_) => {
                    error.set(if joining { "Couldn\u{2019}t link. Check the analytics code and try again." } else { "Couldn\u{2019}t access analytics settings." }.into());
                    None
                }
            });
        });
    };
    let ask = manage.clone();
    let was = std::cell::Cell::new(false);
    effect(move || {
        let now = open.get();
        if was.replace(now) == now {
            return;
        }
        if now {
            untrack(|| ask(AnalyticsLinkAction::Status, Box::new(|_| ())));
        } else {
            code.set(String::new());
        }
    });
    let on = move || linked.get() == Some(true);
    disclosure_of("Link analytics across computers", move || Some(if on() { "Code active" } else { "Optional" }.to_string()), open, move || {
        col().gap(8.0).children([
            note("Count your computers as one user in future usage reports. Copy a code here and enter it on your other computer. This gives no access to chats or devices."),
            when(move || linked.get().is_some(), {
                let manage = manage.clone();
                move || {
                    let (create, unlink, join) = (manage.clone(), manage.clone(), manage.clone());
                    let copy = memo(on);
                    col().gap(8.0).children([
                        row().align(Align::Center).justify(Justify::End).gap(4.0).children([
                            row().swap(copy, move |on| {
                                let create = create.clone();
                                CopyButton::later(if on { "Copy code" } else { "Create and copy code" }, move |done| create(AnalyticsLinkAction::Create, Box::new(move |code| done(code)))).appearance(Appearance::Text).disabled(busy).el()
                            }),
                            when(on, move || {
                                let unlink = unlink.clone();
                                Button::new("Unlink this computer").disabled(busy).on_click(move || unlink(AnalyticsLinkAction::Unlink, Box::new(|_| ()))).el()
                            }),
                        ]),
                        when(move || linked.get() == Some(false), move || {
                            let join = join.clone();
                            row().align(Align::Center).justify(Justify::End).gap(4.0).children([
                                TextField::new(code).label("Analytics code").hint("Analytics code from another computer").el().grow(),
                                Button::new("Link").disabled(move || busy.get() || code.with(|c| c.trim().is_empty())).on_click(move || join(AnalyticsLinkAction::Join, Box::new(|_| ()))).el(),
                            ])
                        }),
                    ])
                }
            }),
            when(move || error.with(|e| !e.is_empty()), move || dialog_error(error)),
        ])
    })
}

fn history(app: App) -> El {
    let (busy, message, failure) = (signal(false), signal(String::new()), signal(String::new()));
    let alive = Alive::here();
    let start = move || {
        busy.set(true);
        message.set(String::new());
        failure.set(String::new());
    };
    let (a, b) = (alive.clone(), alive);
    let export = move || {
        let alive = a.clone();
        start();
        app.export_chat_history().then(move |answer| if alive.is() {
            busy.set(false);
            match answer {
                Ok(Some(saved)) => message.set(format!("Saved {} to {}.", count(saved.count, "chat", "chats"), saved.name)),
                Ok(None) => (),
                Err(e) => failure.set(e),
            }
        });
    };
    let restore = move || {
        let alive = b.clone();
        start();
        app.restore_chat_history().then(move |answer| if alive.is() {
            busy.set(false);
            match answer {
                Ok(Some(n)) if n > 0.0 => message.set(format!("Added {} to Archived chats.", count(n, "chat", "chats"))),
                Ok(_) => (),
                Err(e) => failure.set(e),
            }
        });
    };
    // A row has a line above it after another row, and none after the folded part.
    let after_row = setting(app, |s| !s.telemetry_enabled);
    col().children([
        col().swap(after_row, move |after_row| {
            let (export, restore) = (export.clone(), restore.clone());
            let r = SettingsRow::new("Chat history").hint(HISTORY_HINT).more(HISTORY_MORE);
            (if after_row { r.divided() } else { r }).el(row().gap(8.0).children([
                Button::new("Export\u{2026}").disabled(busy).on_click(export).el().describe(HISTORY_HINT),
                Button::new("Restore\u{2026}").disabled(busy).on_click(restore).el().describe(HISTORY_HINT),
            ]))
        }),
        when(move || message.with(|m| !m.is_empty()), move || note(message).role(Role::Status)),
        when(move || failure.with(|m| !m.is_empty()), move || dialog_error(failure)),
    ])
}
