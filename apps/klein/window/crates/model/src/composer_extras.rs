//! `composer-extras.tsx`: the names and numbers the composer writes: reasoning levels, token counts, limits.

use klein_wire::{RateLimit, ReasoningEffort, Usage};

use crate::js;
use crate::time::now;

/// Every level any agent reports, lowest first, and what it is called.
const EFFORT_LABELS: [(ReasoningEffort, &str); 8] = [
    (ReasoningEffort::None, "None"),
    (ReasoningEffort::Minimal, "Minimal"),
    (ReasoningEffort::Low, "Low"),
    (ReasoningEffort::Medium, "Medium"),
    (ReasoningEffort::High, "High"),
    (ReasoningEffort::Xhigh, "Extra high"),
    (ReasoningEffort::Max, "Max"),
    (ReasoningEffort::Ultra, "Ultra"),
];

pub const EFFORT_LEVELS: [ReasoningEffort; 8] = [
    ReasoningEffort::None,
    ReasoningEffort::Minimal,
    ReasoningEffort::Low,
    ReasoningEffort::Medium,
    ReasoningEffort::High,
    ReasoningEffort::Xhigh,
    ReasoningEffort::Max,
    ReasoningEffort::Ultra,
];

pub fn effort_label(effort: &str) -> String {
    let known = EFFORT_LABELS
        .iter()
        .find(|(level, _)| level.as_str() == effort);
    known.map_or_else(|| capitalized(effort), |(_, label)| (*label).to_owned())
}

fn capitalized(text: &str) -> String {
    let mut chars = text.chars();
    chars.next().map_or_else(String::new, |first| {
        first.to_uppercase().collect::<String>() + chars.as_str()
    })
}

/// A number with up to `digits` places, without zeros at the end.
fn short(value: f64, digits: usize) -> String {
    let text = js::fixed(value, digits);
    if text.contains('.') {
        text.trim_end_matches('0').trim_end_matches('.').to_owned()
    } else {
        text
    }
}

/// Token counts the short way: 1.5k, 120k, 1M. A value that rounds up to the next unit rolls over (999,600 is 1M, not
/// 1000k), and ".0" is dropped.
pub fn compact(value: f64) -> String {
    if value < 1_000.0 {
        return js::number(value);
    }
    if value < 999_500.0 {
        return format!("{}k", short(value / 1_000.0, usize::from(value < 9_950.0)));
    }
    format!("{}M", short(value / 1_000_000.0, 1))
}

pub fn reset_label(limit: &RateLimit) -> Option<String> {
    reset_label_at(limit, now())
}

pub fn reset_label_at(limit: &RateLimit, now: f64) -> Option<String> {
    let resets = limit.resets_at?;
    // Providers report seconds or milliseconds since the epoch.
    let at = if resets < 1e12 {
        resets * 1_000.0
    } else {
        resets
    };
    let minutes = js::round((at - now) / 60_000.0);
    if !minutes.is_finite() || minutes < 0.0 {
        return None;
    }
    if minutes < 60.0 {
        return Some(format!("resets in {}m", js::number(minutes)));
    }
    let hours = js::round(minutes / 60.0);
    Some(if hours < 48.0 {
        format!("resets in {}h", js::number(hours))
    } else {
        format!("resets in {}d", js::number(js::round(hours / 24.0)))
    })
}

pub fn window_name(limit: &RateLimit) -> String {
    // Claude reports its windows by name; two weekly ones can show at once.
    let named = match limit.name.as_str() {
        "five_hour" => "5-hour limit",
        "seven_day" => "Weekly limit",
        "seven_day_opus" => "Weekly limit (Opus)",
        "seven_day_sonnet" => "Weekly limit (Sonnet)",
        // The per-model bucket; "(included models)" would wrap the popover row.
        "seven_day_overage_included" => "Weekly limit (included)",
        "overage" => "Extra usage",
        _ => "",
    };
    if !named.is_empty() {
        return named.to_owned();
    }
    if let Some(minutes) = limit.window_minutes {
        return if minutes % 1_440.0 == 0.0 {
            format!("{}-day limit", js::number(minutes / 1_440.0))
        } else if minutes % 60.0 == 0.0 {
            format!("{}-hour limit", js::number(minutes / 60.0))
        } else {
            format!("{}-minute limit", js::number(minutes))
        };
    }
    format!("{} limit", capitalized(&limit.name))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UsageLevel {
    Low,
    Mid,
    High,
}

impl UsageLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Low => "low",
            Self::Mid => "mid",
            Self::High => "high",
        }
    }
}

/// How close a share is to its limit, on the scale the ring and the bars both use.
pub fn usage_level(fraction: f64) -> UsageLevel {
    if fraction > 0.9 {
        UsageLevel::High
    } else if fraction > 0.7 {
        UsageLevel::Mid
    } else {
        UsageLevel::Low
    }
}

/// What a chat has used, as rows to read.
pub fn usage_rows(usage: Option<&Usage>) -> Vec<(&'static str, String)> {
    let Some(usage) = usage else {
        return Vec::new();
    };
    let mut rows = Vec::new();
    if let Some(used) = usage.context_used {
        let used = js::grouped(used);
        rows.push((
            "Context",
            usage
                .context_window
                .map_or(used.clone(), |of| format!("{used} / {}", js::grouped(of))),
        ));
    }
    let mut count = |name, tokens: Option<f64>| {
        if let Some(tokens) = tokens {
            rows.push((name, js::grouped(tokens)));
        }
    };
    count("Input tokens", usage.input_tokens);
    count("Cached input", usage.cached_input_tokens);
    count("Output tokens", usage.output_tokens);
    count("Reasoning tokens", usage.reasoning_tokens);
    if let Some(cost) = usage.cost_usd {
        rows.push((
            "Cost",
            format!("${}", js::fixed(cost, if cost < 1.0 { 3 } else { 2 })),
        ));
    }
    rows
}
