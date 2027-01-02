//! What several places show at once and nobody owns: accounts, plans, usage, models of every machine, sites and
//! machines. Each is asked for when something that shows it opens.

use std::collections::HashMap;
use std::sync::Arc;

use klein_model::account_standing::{can_sign_in, is_unfinished};
use klein_model::mention_catalog::{
    AgentModels, MODELS_FRESH_MS, agent_models_json, load_agent_models,
};
use klein_model::plan_limits::{FRESH_MS, plan_windows};
use klein_model::shared::ipc::LOCAL_CONNECTION_ID;
use klein_model::time::now;
use klein_wire::*;

use crate::App;
use crate::app::{KnownModels, UsageRead};

/// This computer's lists outlive the window; another machine's are asked for again.
const MODELS_KEY: &str = "klein:mention-models";

impl App {
    /// What the window shows before anything asks for it.
    pub(crate) fn load_stores(self) {
        self.ask(self.klein.machines_snapshot())
            .then(move |snapshot| {
                if let Ok(snapshot) = snapshot {
                    self.machines.set(Arc::new(snapshot));
                }
            });
        self.ask(self.klein.agent_setup_state()).then(move |state| {
            if let Ok(state) = state
                && self.agent_setup.peek().is_none()
            {
                self.agent_setup.set(state);
            }
        });
        self.ask(self.klein.accounts_signing_in())
            .then(move |sign_in| {
                if let Ok(Some(sign_in)) = sign_in
                    && self.account_sign_in.peek().is_none()
                {
                    self.account_sign_in.set(Some(sign_in));
                }
            });
        self.check_running_projects();
    }

    // ---- accounts ----

    /// Reads how the accounts of a provider stand. Starts no agent, so it can be asked whenever something shows them.
    pub fn load_standing(self, provider: &ProviderId) {
        let key = provider.as_str().to_owned();
        let turn = {
            let mut asked = self.standings_asked.borrow_mut();
            let turn = asked.entry(key.clone()).or_default();
            *turn += 1;
            *turn
        };
        self.ask(self.klein.accounts_standing(provider))
            .then(move |standing| {
                if self.standings_asked.borrow().get(&key) != Some(&turn) {
                    return;
                }
                let Ok(mut standing) = standing else { return };
                standing.accounts.retain(|account| !is_unfinished(account));
                self.accounts.update(|all| {
                    all.insert(key, Arc::new(standing));
                });
            });
    }

    /// How a provider's accounts stood when last read; `None` until they were.
    pub fn standing(self, provider: &ProviderId) -> Option<Arc<AccountsStanding>> {
        self.accounts
            .with(|all| all.get(provider.as_str()).cloned())
    }

    /// Reads the accounts of each of these, for `several_accounts`.
    pub fn load_standings(self, providers: &[ProviderId]) {
        for provider in providers.iter().filter(|provider| can_sign_in(provider)) {
            self.load_standing(provider);
        }
    }

    /// The first of these with more than one account here: from then on it matters what happens between them.
    pub fn several_accounts(self, providers: &[ProviderId]) -> Option<ProviderId> {
        self.accounts.with(|all| {
            let several = |provider: &&ProviderId| {
                all.get(provider.as_str())
                    .is_some_and(|standing| standing.accounts.len() > 1)
            };
            providers.iter().find(several).cloned()
        })
    }

    pub(crate) fn accounts_update(self, update: &AccountsUpdate) {
        self.account_sign_in.set(update.sign_in.clone());
        if update.changed == Some(true) {
            self.accounts_changed.update(|count| *count += 1);
            let asked: Vec<String> = self.standings_asked.borrow().keys().cloned().collect();
            for provider in asked {
                self.load_standing(&ProviderId::from(provider.as_str()));
            }
        }
    }

    // ---- plans and usage ----

    /// How much of each agent's plan is used, for the model picker. Not asked again for a few minutes.
    pub fn load_plans(self) {
        if self
            .plans_asked_at
            .get()
            .is_some_and(|at| now() - at < FRESH_MS)
        {
            return;
        }
        self.plans_asked_at.set(Some(now()));
        self.ask(self.klein.fetch_plans())
            .then(move |usage| match usage {
                Ok(usage) => self.plans.set(Arc::new(plan_windows(&usage))),
                Err(_) => self.plans_asked_at.set(None),
            });
    }

    /// Reads plans and logs for Settings. Each agent shows as soon as it has been read.
    pub fn load_usage(self) {
        self.usage_loading.set(true);
        self.usage_error.set(None);
        self.ask(self.klein.fetch_usage()).then(move |usage| {
            match usage {
                // The whole answer, for whatever was missed by joining a read already under way.
                Ok(usage) => {
                    let all: HashMap<String, UsageRead> = usage
                        .into_iter()
                        .map(|read| {
                            let own = UsageRead {
                                accounts: read.accounts,
                                installed: Some(read.installed),
                                plan: Some(read.plan),
                                activity: Some(read.activity),
                            };
                            (read.provider.as_str().to_owned(), own)
                        })
                        .collect();
                    self.usage.set(all);
                    self.usage_at.set(Some(now()));
                }
                Err(error) => self.usage_error.set(Some(error)),
            }
            self.usage_loading.set(false);
        });
    }

    pub(crate) fn usage_update(self, update: ProviderUsageUpdate) {
        self.usage.update(|all| {
            let own = all.entry(update.provider.as_str().to_owned()).or_default();
            if update.accounts.is_some() {
                own.accounts = update.accounts;
            }
            if update.installed.is_some() {
                own.installed = update.installed;
            }
            if update.plan.is_some() {
                own.plan = update.plan;
            }
            if update.activity.is_some() {
                own.activity = update.activity;
            }
        });
    }

    // ---- what every agent can run ----

    /// What a machine's agents offer, as last heard.
    pub fn models_on(self, connection: &str) -> Arc<KnownModels> {
        self.known_models
            .with(|all| all.get(connection).cloned())
            .unwrap_or_else(|| self.remembered_models(connection))
    }

    fn remembered_models(self, connection: &str) -> Arc<KnownModels> {
        let agents = if connection == LOCAL_CONNECTION_ID {
            load_agent_models(self.keep.get(MODELS_KEY).as_deref())
        } else {
            AgentModels::default()
        };
        Arc::new(KnownModels {
            agents,
            ..KnownModels::default()
        })
    }

    fn change_models(self, connection: &str, change: impl FnOnce(&mut KnownModels)) {
        let before = self.known_models.peek().get(connection).cloned();
        let mut next =
            KnownModels::clone(&before.unwrap_or_else(|| self.remembered_models(connection)));
        change(&mut next);
        self.known_models.update(|all| {
            all.insert(connection.to_owned(), Arc::new(next));
        });
    }

    /// Asks a machine's agents for their models, unless they were asked lately.
    pub fn load_models_on(self, connection: &str, project_id: Option<&str>) {
        let fresh = {
            let mut asked = self.models_asked_at.borrow_mut();
            let fresh = asked
                .get(connection)
                .is_some_and(|at| now() - at < MODELS_FRESH_MS);
            if !fresh {
                asked.insert(connection.to_owned(), now());
            }
            fresh
        };
        if fresh {
            return;
        }
        self.change_models(connection, |known| known.loading = true);
        let (connection, project) = (
            connection.to_owned(),
            project_id.unwrap_or_default().to_owned(),
        );
        self.run(async move {
            if let Ok(statuses) = self.ask(self.klein.detect_providers(&connection)).await {
                self.ask_models(&connection, &project, &statuses).await;
            } else {
                self.models_asked_at.borrow_mut().remove(&connection);
            }
            self.change_models(&connection, |known| {
                known.loading = false;
                known.asking.clear();
            });
        });
    }

    async fn ask_models(self, connection: &str, project: &str, statuses: &[ProviderStatus]) {
        let ready: Vec<ProviderId> = statuses
            .iter()
            .filter(|status| status.installed && status.authenticated != Some(false))
            .map(|status| status.provider.clone())
            .collect();
        // One that's gone goes; the rest keep what they last said until they answer.
        self.change_models(connection, |known| {
            known.agents = ready
                .iter()
                .map(|agent| {
                    (
                        agent.clone(),
                        known.agents.get(agent).cloned().unwrap_or_default(),
                    )
                })
                .collect();
            known.asking.clone_from(&ready);
        });
        let asked: Vec<_> = ready
            .into_iter()
            .map(|agent| {
                (
                    self.ask(self.klein.probe_models(connection, &agent, project)),
                    agent,
                )
            })
            .map(|(asked, agent)| {
                let connection = connection.to_owned();
                self.run_for(async move {
                    // An agent that won't list its models can still be asked, on its default.
                    let found = asked.await.ok();
                    self.change_models(&connection, |known| {
                        if let Some(found) = found {
                            known.agents.insert(agent.clone(), Arc::new(found.models));
                        }
                        known.asking.retain(|other| *other != agent);
                    });
                    Ok(())
                })
            })
            .collect();
        for asked in asked {
            _ = asked.await;
        }
        if connection == LOCAL_CONNECTION_ID && !self.fixture.get() {
            self.keep.set(
                MODELS_KEY,
                &agent_models_json(&self.models_on(connection).agents),
            );
        }
    }

    // ---- sites ----

    /// The sites Klein serves, read once; events keep them current.
    pub fn load_sites(self) {
        if self.sites.peek().is_some() {
            return;
        }
        self.ask(self.klein.sites_list())
            .then(move |sites| match sites {
                Ok(sites) if self.sites.peek().is_none() => {
                    self.sites.set(Some(Arc::new(sites)));
                    self.sites_unavailable.set(false);
                }
                Ok(_) => {}
                Err(_) => self.sites_unavailable.set(self.sites.peek().is_none()),
            });
    }

    /// Reads the connected machines again.
    pub fn load_machines(self) {
        self.ask(self.klein.machines_snapshot())
            .then(move |snapshot| {
                if let Ok(snapshot) = snapshot {
                    self.machines.set(Arc::new(snapshot));
                }
            });
    }
}
