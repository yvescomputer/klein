//! `mention-catalog.ts` and `agent-models.ts`: the models and computers the composer's `@` offers, by the names people
//! use for them, and each agent's models as last heard.

use indexmap::IndexMap;
use klein_wire::{
    ConnectionInfoKind, ConnectionStatus, MachineView, MentionMachine, MentionModel, ModelInfo,
    ProviderId,
};
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::js::{self, is_letter_or_number};
use crate::machine_status::{machine_line, machine_state};
use crate::model_list::{model_name, omit_models, organize_models};
use crate::shared::ipc::{is_known_provider, provider_label};
use crate::shared::model_names::{agent_name, by_version, short_model_name};

/// Each agent's models. One that is ready but listed nothing (yet) has an empty list.
pub type AgentModels = IndexMap<ProviderId, Arc<Vec<ModelInfo>>>;

/// Where this computer's lists are stored, as JSON. They outlive the window; another machine's are asked for again.
pub const MODELS_KEY: &str = "klein:mention-models";
/// Asking starts each agent, so not every time a menu opens: this long apart, in milliseconds.
pub const MODELS_FRESH_MS: f64 = 10.0 * 60_000.0;

pub fn load_agent_models(stored: Option<&str>) -> AgentModels {
    let saved: Map<String, Value> = stored
        .and_then(|text| serde_json::from_str(text).ok())
        .unwrap_or_default();
    let read = |(agent, models): (String, Value)| {
        let agent = ProviderId::from(agent.as_str());
        let models: Vec<ModelInfo> = serde_json::from_value(models).ok()?;
        is_known_provider(&agent).then(|| (agent, Arc::new(models)))
    };
    saved.into_iter().filter_map(read).collect()
}

pub fn agent_models_json(agents: &AgentModels) -> String {
    let agents: Map<String, Value> = agents
        .iter()
        .map(|(agent, models)| (agent.as_str().to_owned(), crate::items::to_value(&**models)))
        .collect();
    Value::Object(agents).to_string()
}

/// The vendors' own agents first: a plain "Opus" is Claude's before it's one Antigravity resells.
pub const AGENT_ORDER: [ProviderId; 6] = [
    ProviderId::Claude,
    ProviderId::Codex,
    ProviderId::Antigravity,
    ProviderId::Cursor,
    ProviderId::Opencode,
    ProviderId::Pi,
];

/// Every model as a mention. The newest of a family goes by the family alone ("Astra"), older ones by their full name; a
/// name two agents share says whose it is on the second. Each agent itself comes after its models, for its default.
pub fn model_mentions(
    agents: &AgentModels,
    hidden: &klein_wire::Map<Vec<String>>,
) -> Vec<MentionModel> {
    // An agent's name is its own, whatever a model is called.
    let here = || {
        AGENT_ORDER
            .iter()
            .filter_map(|agent| Some((agent, agents.get(agent)?)))
    };
    let mut taken: HashSet<String> = here()
        .map(|(agent, _)| agent_name(agent).to_lowercase())
        .collect();
    let mut mentions = Vec::new();
    for (agent, listed) in here() {
        let hidden = hidden.get(agent.as_str()).map_or(&[][..], Vec::as_slice);
        let list = omit_models(organize_models(listed), hidden);
        let named: Vec<(&Arc<ModelInfo>, String, Option<String>)> = list
            .all()
            .map(|model| {
                let name = model_name(model).into_owned();
                let family = short_model_name(&name);
                (model, name, family)
            })
            .collect();
        let mut newest: HashMap<&str, usize> = HashMap::new();
        for (at, (_, name, family)) in named.iter().enumerate() {
            let Some(family) = family else { continue };
            if newest
                .get(family.as_str())
                .is_none_or(|best| by_version(name, &named[*best].1).is_lt())
            {
                newest.insert(family, at);
            }
        }
        for (at, (model, name, family)) in named.iter().enumerate() {
            let family = family
                .clone()
                .filter(|family| newest.get(family.as_str()) == Some(&at));
            let names = [
                family,
                Some(name.clone()),
                Some(format!("{name} ({})", agent_name(agent))),
            ];
            let label = names
                .into_iter()
                .flatten()
                .find(|name| !taken.contains(&name.to_lowercase()));
            let Some(label) = label else { continue };
            taken.insert(label.to_lowercase());
            let model = Some(model.id.clone());
            mentions.push(MentionModel {
                label,
                agent: agent.clone(),
                model,
                name: name.clone(),
            });
        }
        mentions.push(MentionModel {
            label: agent_name(agent).to_owned(),
            agent: agent.clone(),
            model: None,
            name: provider_label(agent).to_owned(),
        });
    }
    mentions
}

/// Shown for a bare `@`: a couple from each agent, so every vendor is in sight.
const MODELS_AT_REST: usize = 6;
const MODEL_MATCHES: usize = 8;
const MACHINES: usize = 5;

/// A name starts with the query, or one of its words does. 0 is best; `None` is no match.
fn rank_name(name: &str, needle: &str) -> Option<usize> {
    let lower = name.to_lowercase();
    if lower == needle {
        return Some(0);
    }
    if lower.starts_with(needle) {
        return Some(1);
    }
    let mut words = lower.split(|char: char| char != '.' && !is_letter_or_number(char));
    words.any(|word| word.starts_with(needle)).then_some(2)
}

/// The models an `@query` offers, best first.
pub fn match_models(mentions: &[MentionModel], query: &str) -> Vec<MentionModel> {
    if query.contains('/') {
        return Vec::new();
    }
    let needle = js::trim(query).to_lowercase();
    if needle.is_empty() {
        let mut by_agent: IndexMap<&ProviderId, Vec<&MentionModel>> = IndexMap::new();
        for mention in mentions.iter().filter(|mention| mention.model.is_some()) {
            by_agent.entry(&mention.agent).or_default().push(mention);
        }
        let each = (MODELS_AT_REST / by_agent.len().max(1)).max(1);
        let some = by_agent
            .into_values()
            .flat_map(|list| list.into_iter().take(each));
        return some.take(MODELS_AT_REST).cloned().collect();
    }
    let rank = |mention: &MentionModel| {
        // "gemini" and "gpt" find what their agent runs, after anything actually called that.
        rank_name(&mention.label, &needle)
            .or_else(|| rank_name(&mention.name, &needle).map(|rank| rank + 3))
            .or_else(|| rank_name(provider_label(&mention.agent), &needle).map(|_| 6))
    };
    let mut found: Vec<(usize, &MentionModel)> = mentions
        .iter()
        .filter_map(|mention| Some((rank(mention)?, mention)))
        .collect();
    found.sort_by_key(|(rank, _)| *rank);
    found
        .into_iter()
        .take(MODEL_MATCHES)
        .map(|(_, mention)| mention.clone())
        .collect()
}

#[derive(Debug, Clone, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MachineOption {
    pub mention: MentionMachine,
    /// Its load, or why work can't go there now.
    pub hint: String,
}

/// Paired computers; the one Klein runs on needs no naming.
pub fn machine_options(machines: &[MachineView]) -> Vec<MachineOption> {
    let named = |machine: &&MachineView| {
        machine.connection.kind != ConnectionInfoKind::Local
            && !js::is_blank(&machine.connection.label)
    };
    let option = |machine: &MachineView| MachineOption {
        hint: if machine.connection.status == ConnectionStatus::Connected {
            machine_line(machine)
        } else {
            machine_state(machine).to_owned()
        },
        mention: MentionMachine {
            label: js::one_line(&machine.connection.label),
            machine: machine.connection.id.clone(),
        },
    };
    machines.iter().filter(named).map(option).collect()
}

pub fn match_machines(options: &[MachineOption], query: &str) -> Vec<MachineOption> {
    if query.contains('/') {
        return Vec::new();
    }
    let needle = js::trim(query).to_lowercase();
    let rank = |option: &MachineOption| {
        if needle.is_empty() {
            Some(0)
        } else {
            rank_name(&option.mention.label, &needle)
        }
    };
    let mut found: Vec<(usize, &MachineOption)> = options
        .iter()
        .filter_map(|option| Some((rank(option)?, option)))
        .collect();
    found.sort_by_key(|(rank, _)| *rank);
    found
        .into_iter()
        .take(MACHINES)
        .map(|(_, option)| option.clone())
        .collect()
}
