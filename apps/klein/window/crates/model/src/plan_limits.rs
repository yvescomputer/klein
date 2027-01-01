//! `plan-limits.ts`: how much of each agent's plan is used, for choosing which one to work with.

use indexmap::IndexMap;
use klein_wire::{PlanUsage, PlanUsageState, ProviderId, ProviderUsage, UsageWindow};

use crate::js::re;

pub type PlanWindows = IndexMap<ProviderId, Vec<UsageWindow>>;

/// Plans asked for when the picker opens aren't asked for again this soon, in milliseconds.
pub const FRESH_MS: f64 = 3.0 * 60_000.0;

/// An agent with several accounts works on whichever has room, so the emptiest speaks for it.
pub fn plan_windows(usage: &[ProviderUsage]) -> PlanWindows {
    let fullest = |plan: &PlanUsage| {
        plan.windows
            .iter()
            .map(|window| window.used_percent)
            .fold(0.0, f64::max)
    };
    let mut found = PlanWindows::new();
    for entry in usage {
        let accounts = entry
            .accounts
            .iter()
            .flatten()
            .filter(|of| of.account.enabled);
        let mut plans: Vec<&PlanUsage> = accounts.map(|of| &of.plan).collect();
        if plans.is_empty() {
            plans.push(&entry.plan);
        }
        plans.retain(|plan| plan.state == PlanUsageState::Ok && !plan.windows.is_empty());
        if let Some(best) = plans
            .into_iter()
            .min_by(|a, b| fullest(a).total_cmp(&fullest(b)))
        {
            found.insert(entry.provider.clone(), best.windows.clone());
        }
    }
    found
}

/// "Weekly limit (Fable)" is for one model; "(included)" is still the plan's.
fn model_of(window: &UsageWindow) -> Option<String> {
    let name = re!(r"\(([^)]+)\)$").captures(&window.label)?[1].to_lowercase();
    (!name.starts_with("included")).then_some(name)
}

/// The first of the fullest.
fn tightest<'a>(windows: impl Iterator<Item = &'a UsageWindow>) -> Option<&'a UsageWindow> {
    windows.reduce(|most, window| {
        if window.used_percent > most.used_percent {
            window
        } else {
            most
        }
    })
}

/// The agent's own limit closest to running out.
pub fn agent_limit(windows: &[UsageWindow]) -> Option<&UsageWindow> {
    tightest(windows.iter().filter(|window| model_of(window).is_none()))
}

/// A limit that holds for this model alone.
pub fn model_limit<'a>(windows: &'a [UsageWindow], name: &str) -> Option<&'a UsageWindow> {
    let split = re!(r"[\s-]+");
    let name = name.to_lowercase();
    let words: Vec<&str> = split.split(&name).collect();
    let holds = |window: &&UsageWindow| {
        model_of(window).is_some_and(|model| split.split(&model).all(|word| words.contains(&word)))
    };
    tightest(windows.iter().filter(holds))
}
