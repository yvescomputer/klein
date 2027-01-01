//! `shared/model-names.ts`: what people call agents and models: "Claude", "Astra", "opus 5.5".

use klein_wire::{ModelInfo, ProviderId};
use std::cmp::Ordering;

use crate::js::{self, re};

/// Agents that take Klein's thread tools, so they can hand work on. Cursor's print mode takes no MCP servers.
pub fn can_delegate(provider: Option<&ProviderId>) -> bool {
    provider.is_some_and(|provider| *provider != ProviderId::Cursor)
}

/// An agent as the user says it, where that isn't its product name.
pub fn agent_name(provider: &ProviderId) -> &str {
    match provider {
        ProviderId::Claude => "Claude",
        ProviderId::Codex => "Codex",
        ProviderId::Antigravity => "Antigravity",
        ProviderId::Cursor => "Cursor",
        ProviderId::Opencode => "OpenCode",
        ProviderId::Pi => "Pi",
        ProviderId::Unknown(id) => id,
    }
}

/// The agent a name stands for, by its id, its product or its vendor.
pub fn named_agent(name: &str) -> Option<ProviderId> {
    let key: String = name
        .to_lowercase()
        .chars()
        .filter(char::is_ascii_lowercase)
        .collect();
    Some(match key.as_str() {
        "claude" | "claudecode" | "anthropic" => ProviderId::Claude,
        "codex" | "gpt" | "chatgpt" | "openai" => ProviderId::Codex,
        "antigravity" | "agy" | "gemini" | "google" => ProviderId::Antigravity,
        "cursor" | "cursoragent" => ProviderId::Cursor,
        "opencode" => ProviderId::Opencode,
        "pi" => ProviderId::Pi,
        _ => return None,
    })
}

fn words(text: &str) -> Vec<String> {
    re!(r"[^\p{L}\p{N}.]+")
        .split(&text.to_lowercase())
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The version in a model's name: "GPT-6.3-Astra" is [6, 3].
pub fn model_version(name: &str) -> Vec<f64> {
    let found = re!(r"\d+(?:\.\d+)*").find(name);
    found
        .map(|version| {
            version
                .as_str()
                .split('.')
                .filter_map(|part| part.parse().ok())
                .collect()
        })
        .unwrap_or_default()
}

/// Newer first.
pub fn by_version(a: &str, b: &str) -> Ordering {
    let (a, b) = (model_version(a), model_version(b));
    (0..a.len().max(b.len()))
        .map(|at| {
            b.get(at)
                .unwrap_or(&0.0)
                .total_cmp(a.get(at).unwrap_or(&0.0))
        })
        .find(|order| order.is_ne())
        .unwrap_or(Ordering::Equal)
}

/// The name a model goes by once its vendor and version are left out: "Astra" for "GPT-6.3-Astra", "Opus" for "Claude
/// Opus 5.5". `None` when that isn't one plain word, where the whole name says more ("GPT-6").
pub fn short_model_name(name: &str) -> Option<String> {
    let rest = re!(r"(?i)^(?:claude|chatgpt|gpt|gemini|openai|anthropic|google)([\s\d_-])")
        .replace(name, "$1");
    let rest = re!(r"\d+(?:\.\d+)*").replace_all(&rest, " ");
    let rest = re!(r"[\s_-]+").replace_all(&rest, " ");
    let rest = js::trim(&rest);
    re!(r"^\p{L}{2,}$")
        .is_match(rest)
        .then(|| capitalized(rest))
}

/// The first letter made a capital.
pub fn capitalized(word: &str) -> String {
    let mut chars = word.chars();
    chars
        .next()
        .map(|first| first.to_uppercase().chain(chars).collect())
        .unwrap_or_default()
}

/// The model `name` means in an agent's list: its id, its full name, or enough of it to tell ("astra", "gpt 6.3 astra",
/// "opus 5.5"). Several versions fit a bare family name; the newest is meant.
pub fn find_named_model<'a>(models: &'a [ModelInfo], name: &str) -> Option<&'a ModelInfo> {
    let lower = js::trim(name).to_lowercase();
    let exact = models
        .iter()
        .find(|model| model.id.to_lowercase() == lower)
        .or_else(|| {
            models.iter().find(|model| {
                model
                    .resolved_id
                    .as_ref()
                    .is_some_and(|id| id.to_lowercase() == lower)
            })
        });
    if exact.is_some() {
        return exact;
    }
    let wanted = words(name);
    if wanted.is_empty() {
        return None;
    }
    let said = wanted.join(" ");
    let rank = |model: &ModelInfo| {
        if words(&model.display_name).join(" ") == said {
            0
        } else if short_model_name(&model.display_name)
            .is_some_and(|name| name.to_lowercase() == said)
        {
            1
        } else {
            2
        }
    };
    let fits = |model: &&ModelInfo| {
        let own = [words(&model.display_name), words(&model.id)].concat();
        model.hidden != Some(true) && wanted.iter().all(|word| own.contains(word))
    };
    models.iter().filter(fits).min_by(|a, b| {
        rank(a)
            .cmp(&rank(b))
            .then_with(|| by_version(&a.display_name, &b.display_name))
    })
}

fn model_word(word: &str) -> String {
    // OpenAI writes its reasoning line lowercase.
    if word.starts_with('o') && word[1..].starts_with(|char: char| char.is_ascii_digit()) {
        return word.to_owned();
    }
    if word == "gpt" {
        "GPT".to_owned()
    } else {
        capitalized(word)
    }
}

/// A model's name the way a person would write it, from whatever id the provider uses:
/// `anthropic/claude-sonnet-4-5-20250929` is `Sonnet 4.5`, `gpt-5.6-sol` is `GPT-5.6 Sol` (`state.ts`).
pub fn format_model_name(id: &str) -> String {
    let digit = |text: &str| text.starts_with(|char: char| char.is_ascii_digit());
    let bare = id.rsplit('/').next().unwrap_or(id);
    let bare = re!(r"(?i)[-_@](?:\d{8}|latest|preview)$").replace(bare, "");
    let mut parts: Vec<&str> = bare
        .split(['-', '_'])
        .filter(|part| !part.is_empty())
        .collect();
    // The brand mark beside the name says who made it. Keep the vendor word when a bare version number would be left
    // leading it ("claude-3-5-haiku" reads as "Claude 3.5 Haiku", not "3.5 Haiku").
    if let [vendor, next, ..] = parts[..]
        && ["anthropic", "claude", "openai", "google"].contains(&vendor.to_lowercase().as_str())
        && !digit(next)
    {
        parts.remove(0);
    }
    let mut words: Vec<String> = Vec::new();
    for part in parts {
        if let Some(previous) = words.last_mut().filter(|_| digit(part)) {
            // "4-5" is one version number; "gpt 5" is written "GPT-5".
            if re!(r"^\d+(?:\.\d+)*$").is_match(previous) {
                *previous = format!("{previous}.{part}");
                continue;
            }
            if previous == "GPT" {
                *previous = format!("GPT-{part}");
                continue;
            }
        }
        words.push(model_word(part));
    }
    if words.is_empty() {
        id.to_owned()
    } else {
        words.join(" ")
    }
}
