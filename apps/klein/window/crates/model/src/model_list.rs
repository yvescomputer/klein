//! `model-list.ts`: an agent's models as its menu lists them, and what a choice among them means.

use klein_wire::{
    ChatSummary, ModelInfo, ModelSelection, ProviderId, ProviderStatus, ReasoningEffort,
};
use serde::Serialize;
use std::borrow::Cow;
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::js::{self, re};
use crate::shared::model_names::format_model_name;

/// The model menu's shape: current models first, then older versions.
#[derive(Debug, Clone, Default, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelList {
    /// The newest model of each family, the agent's default first.
    pub primary: Vec<Arc<ModelInfo>>,
    /// Older versions of a primary model's family.
    pub more: Vec<Arc<ModelInfo>>,
    /// What the agent runs when no model is picked.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fallback: Option<Arc<ModelInfo>>,
}

impl ModelList {
    pub fn all(&self) -> impl Iterator<Item = &Arc<ModelInfo>> {
        self.primary.iter().chain(&self.more)
    }
}

/// Short lists are easier to scan whole than to split.
const PRIMARY_LIMIT: usize = 8;

/// "Opus 4.8" is family "opus", version [4, 8]; names without a number have no version.
fn parse_name(name: &str) -> (String, Option<Vec<f64>>) {
    let Some(found) = re!(r"\d+(?:\.\d+)*").find(name) else {
        return (js::trim(name).to_lowercase(), None);
    };
    let family = js::one_line(&format!(
        "{}{}",
        &name[..found.start()],
        &name[found.end()..]
    ))
    .to_lowercase();
    (
        family,
        Some(
            found
                .as_str()
                .split('.')
                .map(|part| part.parse().unwrap_or(0.0))
                .collect(),
        ),
    )
}

fn compare_versions(a: &[f64], b: &[f64]) -> Ordering {
    let part = |version: &[f64], at: usize| version.get(at).copied().unwrap_or(0.0);
    let parts = (0..a.len().max(b.len())).map(|at| part(a, at).total_cmp(&part(b, at)));
    parts.fold(Ordering::Equal, Ordering::then)
}

/// Agents report flat lists: Claude Code sends a "Default (recommended)" alias next to the model it points at, plus
/// every past version of each family. The alias folds into its target, and only the newest of a family stays up front.
pub fn organize_models(models: &[ModelInfo]) -> ModelList {
    let mut listed: Vec<Arc<ModelInfo>> = models
        .iter()
        .filter(|model| model.hidden != Some(true))
        .cloned()
        .map(Arc::new)
        .collect();
    // OpenCode flags a default per upstream provider; with several, none of them is *the* default.
    let mut defaults = listed.iter().filter(|model| model.is_default == Some(true));
    let flagged = defaults
        .next()
        .filter(|_| defaults.next().is_none())
        .cloned();
    // An alias for another listed model is redundant once that model carries the default.
    let target = flagged
        .as_ref()
        .filter(|flagged| flagged.resolved_id.is_some())
        .and_then(|flagged| {
            listed
                .iter()
                .find(|model| {
                    !Arc::ptr_eq(model, flagged) && model.resolved_id == flagged.resolved_id
                })
                .cloned()
        });
    if let (Some(flagged), Some(_)) = (&flagged, &target) {
        listed.retain(|model| !Arc::ptr_eq(model, flagged));
    }
    let fallback = target.or(flagged);

    // A family is per upstream provider: OpenRouter's Sonnet doesn't make Anthropic's an old version.
    type Named = ((String, String), Option<Vec<f64>>);
    let names: Vec<Named> = listed
        .iter()
        .map(|model| {
            let (family, version) = parse_name(&model.display_name);
            (
                (model.provider.clone().unwrap_or_default(), family),
                version,
            )
        })
        .collect();
    let mut newest: HashMap<&(String, String), (usize, &[f64])> = HashMap::new();
    for (at, (family, version)) in names.iter().enumerate() {
        let Some(version) = version else { continue };
        if newest
            .get(family)
            .is_none_or(|(_, best)| compare_versions(version, best).is_gt())
        {
            newest.insert(family, (at, version));
        }
    }
    let is_current = |at: usize| {
        names[at].1.is_none()
            || newest
                .get(&names[at].0)
                .is_some_and(|(best, _)| *best == at)
    };

    let mut primary: Vec<_> = (0..listed.len())
        .filter(|at| is_current(*at))
        .map(|at| listed[at].clone())
        .collect();
    if let Some(at) = fallback
        .as_ref()
        .and_then(|own| primary.iter().position(|model| Arc::ptr_eq(model, own)))
    {
        primary[..=at].rotate_right(1);
    }
    primary.truncate(PRIMARY_LIMIT);
    listed.retain(|model| !primary.iter().any(|shown| Arc::ptr_eq(shown, model)));
    ModelList {
        primary,
        more: listed,
        fallback,
    }
}

/// Takes models the user hid in Settings out of the menu. The agent's own default stays the fallback, so a chat that
/// hasn't picked still names it.
pub fn omit_models(mut list: ModelList, hidden: &[String]) -> ModelList {
    list.primary.retain(|model| !hidden.contains(&model.id));
    list.more.retain(|model| !hidden.contains(&model.id));
    list
}

/// The listed model a chat's model id refers to: an exact id, else whatever resolves to it.
pub fn find_model<'a>(list: &'a ModelList, id: Option<&str>) -> Option<&'a Arc<ModelInfo>> {
    let id = id?;
    list.all().find(|model| model.id == id).or_else(|| {
        list.all()
            .find(|model| model.resolved_id.as_deref() == Some(id))
    })
}

/// An explicit choice belongs to the draft. Otherwise only use a default available on this connection.
pub fn draft_agent(
    picked: Option<&ProviderId>,
    preferred: Option<&ModelSelection>,
    statuses: Option<&[ProviderStatus]>,
    chats: &[ChatSummary],
    connection_id: &str,
) -> Option<ProviderId> {
    let (None, Some(statuses)) = (picked, statuses) else {
        return picked.cloned();
    };
    let ready: Vec<&ProviderId> = statuses
        .iter()
        .filter(|status| status.installed && status.authenticated != Some(false))
        .map(|status| &status.provider)
        .collect();
    if let Some(preferred) = preferred.filter(|preferred| ready.contains(&&preferred.provider)) {
        return Some(preferred.provider.clone());
    }
    let last = chats
        .iter()
        .find(|chat| chat.connection_id == connection_id && ready.contains(&&chat.provider));
    let any = last
        .map(|chat| &chat.provider)
        .or_else(|| ready.first().copied());
    any.or_else(|| {
        statuses
            .iter()
            .find(|status| status.installed)
            .map(|status| &status.provider)
    })
    .cloned()
}

/// A draft keeps only its explicit pick. Follow the preference until then, including before discovery finishes. Another
/// machine may lack this model.
pub fn resolve_draft_model(
    picked: Option<&str>,
    preferred: Option<&str>,
    models: Option<&[ModelInfo]>,
) -> Option<String> {
    let (None, Some(preferred)) = (picked, preferred) else {
        return picked.map(str::to_owned);
    };
    let has = |model: &ModelInfo| {
        model.hidden != Some(true)
            && (model.id == preferred || model.resolved_id.as_deref() == Some(preferred))
    };
    models
        .is_none_or(|models| models.iter().any(has))
        .then(|| preferred.to_owned())
}

/// A chat can explicitly turn off an inherited Fast setting.
pub fn fast_mode_enabled(fast_mode: Option<bool>, model: Option<&ModelInfo>) -> bool {
    model.is_none_or(|model| model.supports_fast_mode != Some(false))
        && fast_mode
            .or_else(|| model?.default_fast_mode)
            .unwrap_or(false)
}

/// Models from more than one upstream provider, so rows need to say whose each one is.
pub fn mixes_providers(list: &ModelList) -> bool {
    let of = |model: &Arc<ModelInfo>| {
        model
            .provider
            .clone()
            .filter(|provider| !provider.is_empty())
    };
    list.all().filter_map(of).collect::<HashSet<_>>().len() > 1
}

/// What a model is called. A display name that only respells the id (Codex's "GPT-6.1-Sol") is written the way an id is,
/// so a chat shows the same name before and after its model list loads.
pub fn model_name(option: &ModelInfo) -> Cow<'_, str> {
    let squash = |text: &str| {
        re!(r"[\s_.-]+")
            .replace_all(&text.to_lowercase(), "")
            .into_owned()
    };
    let bare = option.id.rsplit('/').next().unwrap_or_default();
    if option.display_name == option.id || squash(&option.display_name) == squash(bare) {
        format_model_name(&option.id).into()
    } else {
        (&option.display_name).into()
    }
}

// ---- reasoning effort ------------------------------------------------------------------------

/// Offered when an agent takes an effort but doesn't list levels per model.
pub const DEFAULT_EFFORTS: [ReasoningEffort; 3] = [
    ReasoningEffort::Low,
    ReasoningEffort::Medium,
    ReasoningEffort::High,
];

/// The levels a model offers: its own when it lists them. A model listed without any, next to ones that have them, has no
/// effort control; when no model says (or the model isn't known), the common three.
pub fn effort_levels(list: &ModelList, model: Option<&ModelInfo>) -> Vec<ReasoningEffort> {
    own_levels(list, model).unwrap_or_else(|| DEFAULT_EFFORTS.to_vec())
}

/// The same, or `None` when no model says.
fn own_levels(list: &ModelList, model: Option<&ModelInfo>) -> Option<Vec<ReasoningEffort>> {
    let model = model?;
    let levels = |model: &ModelInfo| {
        model
            .reasoning_efforts
            .clone()
            .filter(|levels| !levels.is_empty())
    };
    match levels(model) {
        Some(own) => Some(own.iter().map(|level| level.as_str().into()).collect()),
        None => list
            .all()
            .any(|other| levels(other).is_some())
            .then(Vec::new),
    }
}

/// An effort carried over to another model: kept when that model offers it (or doesn't say), else back to Auto rather
/// than a level it lacks.
pub fn fit_effort(
    effort: Option<&ReasoningEffort>,
    models: Option<&[ModelInfo]>,
    id: Option<&str>,
) -> Option<ReasoningEffort> {
    let (Some(wanted), Some(models)) = (effort, models) else {
        return effort.cloned();
    };
    let list = organize_models(models);
    let model = if id.is_none() {
        list.fallback.as_ref()
    } else {
        find_model(&list, id)
    };
    let Some(model) = model else {
        return effort.cloned();
    };
    // Agents that list no levels at all take whatever they're given, as before.
    let fits = own_levels(&list, Some(model)).is_none_or(|levels| levels.contains(wanted));
    fits.then(|| wanted.clone())
}

/// Keep an unset speed inherited. Clear explicit Fast when changing to a model that lacks it.
pub fn fit_model_settings(
    effort: Option<&ReasoningEffort>,
    fast_mode: Option<bool>,
    models: Option<&[ModelInfo]>,
    id: Option<&str>,
) -> (Option<ReasoningEffort>, Option<bool>) {
    let effort = fit_effort(effort, models, id);
    if fast_mode.is_none() {
        return (effort, None);
    }
    let list = organize_models(models.unwrap_or_default());
    let model = if id.is_none() {
        list.fallback.as_ref()
    } else {
        find_model(&list, id)
    };
    (
        effort,
        Some(fast_mode_enabled(fast_mode, model.map(|model| &**model))),
    )
}

/// The levels a default effort can be: every one the agents' models report, lowest first by `order`, or the common three
/// before any has reported.
pub fn reported_efforts<'a>(
    lists: impl IntoIterator<Item = &'a [ModelInfo]>,
    order: &[ReasoningEffort],
) -> Vec<ReasoningEffort> {
    let mut seen: Vec<ReasoningEffort> = Vec::new();
    for level in lists
        .into_iter()
        .flatten()
        .flat_map(|model| model.reasoning_efforts.iter().flatten())
    {
        let level = level.as_str().into();
        if !seen.contains(&level) {
            seen.push(level);
        }
    }
    if seen.is_empty() {
        return DEFAULT_EFFORTS.to_vec();
    }
    // Levels outside the known order (an agent's own names) go last.
    seen.sort_by_key(|level| {
        order
            .iter()
            .position(|known| known == level)
            .unwrap_or(order.len())
    });
    seen
}
