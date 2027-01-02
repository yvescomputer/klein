//! Times as the user's own clock has them, written as the window always wrote them in English.

use jiff::civil::{Date, Weekday};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan, ZonedDateTime};
use std::cell::{Cell, RefCell};

pub const MINUTE: f64 = 60_000.0;
pub const HOUR: f64 = 60.0 * MINUTE;
pub const DAY: f64 = 24.0 * HOUR;

thread_local! {
    static PINNED: Cell<Option<f64>> = const { Cell::new(None) };
    static ZONE: RefCell<Option<TimeZone>> = const { RefCell::new(None) };
}

/// Milliseconds since 1970, as `Date.now()`.
pub fn now() -> f64 {
    PINNED
        .get()
        .unwrap_or_else(|| Timestamp::now().as_millisecond() as f64)
}

/// Stop this thread's clock at a moment, or let it go on: a test, or a capture that should look the same each time.
pub fn pin_clock(ms: Option<f64>) {
    PINNED.set(ms);
}

/// Put this thread's clock in another zone than the computer's.
pub fn pin_zone(zone: Option<TimeZone>) {
    ZONE.set(zone);
}

/// The zone of the user's clock.
pub fn zone() -> TimeZone {
    ZONE.with_borrow(Clone::clone)
        .unwrap_or_else(TimeZone::system)
}

/// A moment on a clock. Most callers have `local`; a test picks its own.
pub fn zoned(ms: f64, zone: &TimeZone) -> ZonedDateTime {
    let ms = if ms.is_finite() { ms } else { 0.0 };
    Timestamp::from_millisecond(ms as i64)
        .unwrap_or_default()
        .to_zoned_datetime(zone.clone())
}

pub fn local(ms: f64) -> ZonedDateTime {
    zoned(ms, &zone())
}

/// Midnight at the start of a date, in milliseconds.
pub fn midnight(date: Date, zone: &TimeZone) -> f64 {
    let start = date
        .to_zoned_datetime(zone.clone())
        .and_then(|day| day.start_of_day());
    start
        .map(|start| start.timestamp().as_millisecond() as f64)
        .unwrap_or_default()
}

/// The date `days` after this one.
pub fn days_after(date: Date, days: i32) -> Date {
    date.checked_add(days.days()).unwrap_or(date)
}

/// "3:05 PM"
pub fn clock(at: &ZonedDateTime) -> String {
    let hour = at.hour();
    let twelve = if hour % 12 == 0 { 12 } else { hour % 12 };
    format!(
        "{twelve}:{:02} {}",
        at.minute(),
        if hour < 12 { "AM" } else { "PM" }
    )
}

/// "3:05:07 PM"
pub fn clock_with_seconds(at: &ZonedDateTime) -> String {
    let short = clock(at);
    let (time, half) = short.split_once(' ').unwrap_or((&short, ""));
    format!("{time}:{:02} {half}", at.second())
}

/// "Mon"
pub fn weekday(at: &ZonedDateTime) -> &'static str {
    match at.weekday() {
        Weekday::Monday => "Mon",
        Weekday::Tuesday => "Tue",
        Weekday::Wednesday => "Wed",
        Weekday::Thursday => "Thu",
        Weekday::Friday => "Fri",
        Weekday::Saturday => "Sat",
        Weekday::Sunday => "Sun",
    }
}

fn month(at: &ZonedDateTime) -> &'static str {
    const MONTHS: [&str; 12] = [
        "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
    ];
    MONTHS[at.month() as usize - 1]
}

/// "Sep 5"
pub fn month_day(at: &ZonedDateTime) -> String {
    format!("{} {}", month(at), at.day())
}

/// "Sep 5, 2026"
pub fn month_day_year(at: &ZonedDateTime) -> String {
    format!("{} {}, {}", month(at), at.day(), at.year())
}

/// "9/5/2026"
pub fn date(at: &ZonedDateTime) -> String {
    format!("{}/{}/{}", at.month(), at.day(), at.year())
}

/// "9/5/2026, 3:05:07 PM"
pub fn date_and_clock(at: &ZonedDateTime) -> String {
    format!("{}, {}", date(at), clock_with_seconds(at))
}

/// `until-time.ts`: "3:05 PM" today, "Mon 3:05 PM" this week, else the day.
pub fn until_time(ms: f64, now: f64) -> String {
    until_time_in(ms, now, &zone())
}

pub fn until_time_in(ms: f64, now: f64, zone: &TimeZone) -> String {
    let at = zoned(ms, zone);
    if at.date() == zoned(now, zone).date() {
        clock(&at)
    } else if (ms - now).abs() < 6.0 * DAY {
        format!("{} {}", weekday(&at), clock(&at))
    } else {
        month_day(&at)
    }
}
