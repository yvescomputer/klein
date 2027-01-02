//! `ui/greeting.ts`: the line above a new chat's composer, as someone in the room would put it.

use jiff::ZonedDateTime;
use jiff::civil::Weekday::{Friday, Monday, Saturday, Sunday};

/// The time of day and a question.
pub fn greeting(now: &ZonedDateTime) -> &'static str {
    let (hour, day) = (now.hour(), now.weekday());
    if now.month() == 1 && now.day() == 1 && hour >= 5 {
        return "Happy New Year. What's first?";
    }
    match hour {
        0..5 => "What's keeping you up tonight?",
        5..7 => "You're up early. What's first?",
        7..12 => match day {
            Monday => "A new week. Where do we start?",
            Saturday => "Saturday morning. What are we making?",
            Sunday => "Sunday morning. What's on your mind?",
            _ => "Good morning. What's on today?",
        },
        12..18 if day == Friday && hour >= 15 => "Almost the weekend. What's left?",
        12..18 => "Good afternoon. What's next?",
        18..23 if day == Friday => "Friday evening. One more thing?",
        18..23 => "Good evening. What are we working on?",
        _ => "It's getting late. One last thing?",
    }
}
