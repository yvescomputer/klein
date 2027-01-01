//! `model-picker.ts`: what the model picker lists: the models used lately, then every agent's, and what a search across
//! all of them finds.

use klein_wire::{ChatSummary, ModelInfo, PinnedModel, ProviderId, ReasoningEffort};
use serde::Serialize;
use std::collections::HashSet;
use std::sync::Arc;

use crate::composer_extras::EFFORT_LEVELS;
use crate::js::{self, is_letter_or_number, re};
use crate::model_list::*;
use crate::shared::ipc::provider_label;
use crate::shared::model_names::named_agent;

/// One agent as the picker sees it.
#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AgentCatalog {
    pub agent: ProviderId,
    /// Every model it reported, for naming one that Settings hides.
    pub offered: ModelList,
    /// The ones to choose from.
    pub list: ModelList,
}

#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelChoice {
    pub agent: ProviderId,
    pub model: Arc<ModelInfo>,
    /// Goes along with the model when given; otherwise the level is carried over. `Some(None)` is Auto.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub effort: Option<Option<ReasoningEffort>>,
}

pub fn catalog(agent: ProviderId, models: &[ModelInfo], hidden: &[String]) -> AgentCatalog {
    let offered = organize_models(models);
    AgentCatalog {
        agent,
        list: omit_models(offered.clone(), hidden),
        offered,
    }
}

pub fn models_of(entry: &AgentCatalog) -> impl Iterator<Item = &Arc<ModelInfo>> {
    entry.list.all()
}

/// The very same entry of a list, or one that says all the same.
fn is(a: &Arc<ModelInfo>, b: &Arc<ModelInfo>) -> bool {
    Arc::ptr_eq(a, b) || a == b
}

/// A chat keeps the id or the name it ran, depending on the agent.
fn ran_model<'a>(entry: &'a AgentCatalog, ran: &str) -> Option<&'a Arc<ModelInfo>> {
    let named = |option: &&Arc<ModelInfo>| option.display_name == ran || model_name(option) == ran;
    let model =
        find_model(&entry.offered, Some(ran)).or_else(|| entry.offered.all().find(named))?;
    models_of(entry)
        .any(|shown| is(shown, model))
        .then_some(model)
}

/// The models last chosen here, each with the level it last ran at. Chats an agent started don't count: nobody picked
/// theirs. Models since gone or hidden are left out.
pub fn recent_models(
    chats: &[ChatSummary],
    connection_id: &str,
    catalogs: &[AgentCatalog],
    limit: usize,
) -> Vec<ModelChoice> {
    let mut chosen: Vec<(&ChatSummary, &str)> = chats
        .iter()
        .filter(|chat| {
            chat.connection_id == connection_id
                && chat.started_by.is_none()
                && chat.spawned_from.is_none()
        })
        .filter_map(|chat| Some((chat, chat.model.as_deref()?)))
        .collect();
    chosen.sort_by(|(a, _), (b, _)| b.updated_at.total_cmp(&a.updated_at));
    let (mut ran, mut listed) = (HashSet::new(), HashSet::new());
    let mut found = Vec::new();
    for (chat, name) in chosen {
        if found.len() == limit {
            break;
        }
        if !ran.insert((chat.provider.as_str(), name)) {
            continue;
        }
        let Some(entry) = catalogs.iter().rfind(|entry| entry.agent == chat.provider) else {
            continue;
        };
        let Some(model) = ran_model(entry, name) else {
            continue;
        };
        if !listed.insert((chat.provider.as_str(), model.id.as_str())) {
            continue;
        }
        let effort = chat
            .effort
            .clone()
            .filter(|effort| effort_levels(&entry.offered, Some(model)).contains(effort));
        found.push(ModelChoice {
            agent: chat.provider.clone(),
            model: model.clone(),
            effort: Some(effort),
        });
    }
    found
}

/// More than this is a list to read, not one to pick from.
const USUAL: usize = 5;

/// What the picker opens with.
#[derive(Debug, Clone, PartialEq, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsualModels {
    pub pins: Vec<ModelChoice>,
    pub others: Vec<ModelChoice>,
}

/// What the picker opens with: the pinned models, then the ones in use here lately, and one of every agent that has none
/// of those. After the pins they keep the agents' order, not the latest first, so each is where it was. Older versions
/// are only there when pinned or in use now.
pub fn usual_models(
    catalogs: &[AgentCatalog],
    pinned: &[PinnedModel],
    recent: &[ModelChoice],
    current: Option<(&ProviderId, &str)>,
) -> UsualModels {
    let plain = |agent: &ProviderId, model: &Arc<ModelInfo>| ModelChoice {
        agent: agent.clone(),
        model: model.clone(),
        effort: None,
    };
    let pin = |pin: &PinnedModel| {
        let entry = catalogs.iter().find(|entry| entry.agent == pin.provider)?;
        models_of(entry)
            .find(|option| option.id == pin.model)
            .map(|model| plain(&pin.provider, model))
    };
    let pins: Vec<ModelChoice> = pinned.iter().filter_map(pin).collect();
    let has = |list: &[&ModelChoice], agent: &ProviderId, id: &str| {
        list.iter()
            .any(|choice| choice.agent == *agent && choice.model.id == id)
    };
    let pinned: Vec<&ModelChoice> = pins.iter().collect();
    let listed = |choice: &ModelChoice| {
        let mut own = catalogs.iter().filter(|entry| entry.agent == choice.agent);
        own.any(|entry| {
            entry
                .list
                .primary
                .iter()
                .any(|model| is(model, &choice.model))
        })
    };
    let lately: Vec<&ModelChoice> = recent
        .iter()
        .filter(|choice| !has(&pinned, &choice.agent, &choice.model.id) && listed(choice))
        .take(USUAL)
        .collect();
    let mut others = Vec::new();
    for entry in catalogs {
        let agent = &entry.agent;
        // Trying another one doesn't take it away: only what is pinned or used stands in for it.
        let best = if pinned
            .iter()
            .chain(&lately)
            .any(|choice| choice.agent == *agent)
        {
            None
        } else {
            let fallback = entry.offered.fallback.as_ref();
            fallback
                .filter(|own| models_of(entry).any(|model| is(model, own)))
                .or_else(|| models_of(entry).next())
        };
        let shows = |model: &&Arc<ModelInfo>| {
            best.is_some_and(|best| is(best, model))
                || (!has(&pinned, agent, &model.id)
                    && (has(&lately, agent, &model.id)
                        || current == Some((agent, model.id.as_str()))))
        };
        others.extend(
            models_of(entry)
                .filter(shows)
                .map(|model| plain(agent, model)),
        );
    }
    UsualModels { pins, others }
}

fn words_of(text: &str) -> Vec<String> {
    let text = text.to_lowercase();
    let words = text.split(|char: char| char != '.' && !is_letter_or_number(char));
    words
        .filter(|word| !word.is_empty())
        .map(str::to_owned)
        .collect()
}

/// The level a word asks for, also while it's being typed: "high", "hi", "xhigh".
fn effort_named(word: &str) -> Option<&'static ReasoningEffort> {
    static LEVELS: [ReasoningEffort; 8] = EFFORT_LEVELS;
    let typed = || {
        LEVELS
            .iter()
            .find(|level| js::length(word) > 1 && level.as_str().starts_with(word))
    };
    LEVELS
        .iter()
        .find(|level| level.as_str() == word)
        .or_else(typed)
}

/// How well a model answers one word: its own name, then its id, its agent, and last what is said about it.
fn rank_word(word: &str, agent: &ProviderId, model: &ModelInfo) -> Option<usize> {
    let starts = |text: &str| words_of(text).iter().any(|part| part.starts_with(word));
    let name = words_of(&model_name(model));
    if name.iter().any(|part| part == word) {
        return Some(0);
    }
    if name.iter().any(|part| part.starts_with(word)) {
        return Some(1);
    }
    if starts(&model.id) || model.id.to_lowercase().contains(word) {
        return Some(2);
    }
    if named_agent(word).as_ref() == Some(agent) || starts(provider_label(agent)) {
        return Some(3);
    }
    if model
        .provider
        .as_ref()
        .is_some_and(|provider| provider.to_lowercase().starts_with(word))
    {
        return Some(3);
    }
    (js::length(word) > 2 && starts(model.description.as_deref().unwrap_or_default())).then_some(6)
}

/// Every agent's models that answer all the words, best first. A word that names a reasoning level and nothing in the
/// model sets the level instead: "astra high". `first` breaks ties, so the models used lately lead.
pub fn search_models(
    catalogs: &[AgentCatalog],
    query: &str,
    first: &[ModelChoice],
) -> Vec<ModelChoice> {
    let words = words_of(&re!(r"(?i)extra[\s-]+high").replace(query, "xhigh"));
    if words.is_empty() {
        return Vec::new();
    }
    let lately = |agent: &ProviderId, model: &ModelInfo| {
        let at = first
            .iter()
            .position(|other| other.agent == *agent && other.model.id == model.id);
        at.unwrap_or(first.len())
    };
    let answer = |agent: &ProviderId, model: &Arc<ModelInfo>| {
        // Only levels it lists itself: an agent that lists none may take none.
        let levels = model.reasoning_efforts.as_deref().unwrap_or_default();
        let (mut rank, mut effort) = (0, None);
        for word in &words {
            let own = rank_word(word, agent, model);
            // "high" is a level before it's a word in some description, but not before a name that has it.
            let level = effort_named(word).filter(|level| {
                words.len() > 1 && own.is_none_or(|own| own > 1 && level.as_str() == word)
            });
            match level {
                Some(level) if !levels.iter().any(|own| own.as_str() == level.as_str()) => {
                    return None;
                }
                Some(level) => effort = Some(Some(level.clone())),
                None => rank += own?,
            }
        }
        Some((
            rank,
            ModelChoice {
                agent: agent.clone(),
                model: model.clone(),
                effort,
            },
        ))
    };
    let mut found = Vec::new();
    for entry in catalogs {
        for (at, model) in models_of(entry).enumerate() {
            if let Some((rank, choice)) = answer(&entry.agent, model) {
                found.push((
                    (
                        rank,
                        at >= entry.list.primary.len(),
                        lately(&entry.agent, model),
                    ),
                    choice,
                ));
            }
        }
    }
    found.sort_by_key(|(key, _)| *key);
    found.into_iter().map(|(_, choice)| choice).collect()
}

/// What a model is, in a line: what its agent says of it, then how much it can hold.
pub fn model_facts(agent: &ProviderId, model: &ModelInfo) -> String {
    let said = js::trim(model.description.as_deref().unwrap_or_default());
    let mut facts = said.to_owned();
    if !said.is_empty() && !said.ends_with(['.', '!', '?']) {
        facts.push('.');
    }
    if let Some(window) = model.context_window {
        if !facts.is_empty() {
            facts.push(' ');
        }
        facts.push_str(&if window >= 999_500.0 {
            let text = js::fixed(window / 1e6, 1);
            format!("{}M context.", text.strip_suffix(".0").unwrap_or(&text))
        } else {
            format!("{}K context.", js::number(js::round(window / 1_000.0)))
        });
    }
    if facts.is_empty() {
        format!("{} runs it as {}.", provider_label(agent), model.id)
    } else {
        facts
    }
}
