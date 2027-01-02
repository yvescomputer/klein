//! Which agents each computer can run, and the models they have.

use std::collections::HashSet;
use std::sync::Arc;

use klein_model::machine_status::allows_work;
use klein_model::model_list::{draft_agent, fit_model_settings, resolve_draft_model};
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT};
use klein_model::state::worktree_blocker;
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_wire::*;

use crate::App;
use crate::ask::Ask;
use crate::words::target_key;

/// How long an agent's list of models holds for new chats.
const PROBE_TTL_MS: f64 = 5.0 * 60_000.0;
/// And when the agent picker opens, where the user looks for what they just installed.
pub(crate) const DETECT_PICKER_MS: f64 = 5_000.0;

fn model_key(connection: &str, provider: &ProviderId) -> String {
    format!("{connection}:{}", provider.as_str())
}

/// What the chat in front needs the models of an agent for.
#[derive(Clone, PartialEq)]
pub(crate) struct Probe {
    tab_id: String,
    connection_id: String,
    project_id: String,
    provider: ProviderId,
}

impl App {
    /// Looks for the agents a connection can run. Rows already shown stay up while they are checked again, and only the
    /// latest look lands.
    pub fn refresh_providers(self, connection: &str) {
        drop(self.look_for_agents(connection));
    }

    /// Looks for the agents on this computer once more, not taking the answer of a moment ago. Done when they are known.
    pub fn recheck_agents(self) -> Ask<()> {
        let forgotten = self.agent_setup_forget();
        self.run_for(async move {
            forgotten.await?;
            self.look_for_agents(LOCAL_CONNECTION_ID).await
        })
    }

    /// The same, done when they are known or could not be read.
    pub fn look_for_agents(self, connection: &str) -> Ask<()> {
        let run = {
            let mut runs = self.detect_run.borrow_mut();
            let run = runs.entry(connection.to_owned()).or_default();
            *run += 1;
            *run
        };
        self.detected.borrow_mut().insert(connection.to_owned());
        self.detected_at
            .borrow_mut()
            .insert(connection.to_owned(), now());
        if !self.providers.peek().contains_key(connection) {
            self.providers.update(|all| {
                all.insert(connection.to_owned(), None);
            });
        }
        let connection = connection.to_owned();
        self.detecting.update(|all| {
            all.insert(connection.clone());
        });
        let asked = self.ask(self.klein.detect_providers(&connection));
        self.run_for(async move {
            let statuses = asked.await;
            if self.detect_run.borrow().get(&connection) != Some(&run) {
                return Ok(());
            }
            self.detecting.update(|all| {
                all.remove(&connection);
            });
            let statuses = if let Ok(statuses) = statuses {
                // Signed in after all: should that change again, the note comes back.
                self.sign_in_dismissed.update(|all| {
                    let kept = all.entry(connection.clone()).or_default();
                    kept.retain(|provider| {
                        statuses.iter().any(|status| {
                            status.provider.as_str() == provider
                                && status.authenticated == Some(false)
                        })
                    });
                });
                statuses
            } else {
                self.detected.borrow_mut().remove(&connection);
                Vec::new()
            };
            self.providers.update(|all| {
                all.insert(connection, Some(Arc::new(statuses)));
            });
            Ok(())
        })
    }

    pub fn ensure_providers(self, connection: &str) {
        if !self.detected.borrow().contains(connection) {
            self.refresh_providers(connection);
        }
    }

    /// Agents get installed and signed in while Klein is open: look again, but not on every glance.
    pub(crate) fn recheck_providers(self, connection: &str, max_age: f64) {
        let last = self
            .detected_at
            .borrow()
            .get(connection)
            .copied()
            .unwrap_or(0.0);
        if now() - last >= max_age {
            self.refresh_providers(connection);
        }
    }

    /// The agent picker opened: the user may look for what they just installed.
    pub fn picker_opened(self, connection: &str) {
        self.recheck_providers(connection, DETECT_PICKER_MS);
    }

    pub fn dismiss_sign_in(self, connection: &str, provider: &ProviderId) {
        self.sign_in_dismissed.update(|all| {
            let own: &mut HashSet<String> = all.entry(connection.to_owned()).or_default();
            own.insert(provider.as_str().to_owned());
        });
    }

    fn statuses(self, connection: &str) -> Option<Arc<Vec<ProviderStatus>>> {
        self.providers
            .with(|all| all.get(connection).cloned().flatten())
    }

    /// The agent a new chat starts with: the one picked, else the preferred one, else the last used.
    pub fn draft_provider(self, tab: &Tab) -> Option<ProviderId> {
        let statuses = self.statuses(&tab.connection_id);
        let settings = self.settings.get();
        self.chats.with(|chats| {
            draft_agent(
                tab.provider.as_ref(),
                settings.default_model.as_ref(),
                statuses.as_deref().map(Vec::as_slice),
                chats,
                &tab.connection_id,
            )
        })
    }

    /// The models an agent reported for new chats on a connection.
    pub fn models_for(
        self,
        connection: &str,
        provider: &ProviderId,
    ) -> Option<Arc<ProviderModels>> {
        let key = model_key(connection, provider);
        self.draft_models.with(|all| all.get(&key).cloned())
    }

    pub fn models_error(self, connection: &str, provider: &ProviderId) -> Option<String> {
        let key = model_key(connection, provider);
        self.draft_model_errors.with(|all| all.get(&key).cloned())
    }

    pub fn is_probing(self, connection: &str, provider: &ProviderId) -> bool {
        let key = model_key(connection, provider);
        self.probing.with(|all| all.contains_key(&key))
    }

    /// The model a new chat starts with.
    pub fn draft_model(self, tab: &Tab, provider: Option<&ProviderId>) -> Option<String> {
        let Some(provider) = provider else {
            return tab.model.clone();
        };
        let settings = self.settings.get();
        let preferred = settings
            .default_model
            .as_ref()
            .filter(|selection| selection.provider == *provider)
            .map(|selection| selection.model.as_str());
        let models = self.models_for(&tab.connection_id, provider);
        resolve_draft_model(
            tab.model.as_deref(),
            preferred,
            models.as_ref().map(|found| found.models.as_slice()),
        )
    }

    /// Drafts and pending handoffs list models live. What the chat in front needs is followed here.
    pub(crate) fn probe_wanted(self) -> Option<Probe> {
        let tab = self.active_tab.get()?;
        let provider = if tab.status == TabStatus::Draft {
            self.draft_provider(&tab)?
        } else {
            tab.handoff.as_ref()?.provider.clone()
        };
        Some(Probe {
            tab_id: tab.id.clone(),
            connection_id: tab.connection_id.clone(),
            project_id: tab.project_id.clone(),
            provider,
        })
    }

    /// Each agent and machine is asked once every few minutes, not on every visit to a draft, as a probe starts an
    /// agent. A list already shown stays up while a newer one is fetched.
    pub(crate) fn probe(self, wanted: Probe) {
        let nonce = self.probe_nonce.peek();
        let again = self.probed.replace(Some((wanted.clone(), nonce)));
        if again.is_some_and(|(before, count)| before == wanted && count == nonce) {
            return;
        }
        let Probe {
            tab_id,
            connection_id,
            project_id,
            provider,
        } = wanted;
        let key = model_key(&connection_id, &provider);
        let fresh = self
            .probed_at
            .borrow()
            .get(&key)
            .is_some_and(|at| now() - at < PROBE_TTL_MS);
        if let Some(known) = self.draft_models.peek().get(&key).filter(|_| fresh) {
            self.fit(&tab_id, &connection_id, &provider, known);
            return;
        }
        // The service shares probes in flight, two handoffs to the same agent in different tabs included.
        self.probed_at.borrow_mut().insert(key.clone(), now());
        self.draft_model_errors.update(|errors| {
            errors.remove(&key);
        });
        self.probing
            .update(|busy| *busy.entry(key.clone()).or_default() += 1);
        self.ask(
            self.klein
                .probe_models(&connection_id, &provider, &project_id),
        )
        .then(move |found| {
            match found {
                Ok(found) => {
                    let found = Arc::new(found);
                    self.draft_models.update(|all| {
                        all.insert(key.clone(), found.clone());
                    });
                    self.fit(&tab_id, &connection_id, &provider, &found);
                }
                // Kept, so the model menu says why there's nothing to pick rather than that there's nothing.
                Err(error) => {
                    self.probed_at.borrow_mut().remove(&key);
                    self.draft_model_errors.update(|errors| {
                        errors.insert(key.clone(), error.clone());
                    });
                    self.update_tab(&tab_id, |tab| {
                        if let Some(handoff) = tab
                            .handoff
                            .as_mut()
                            .filter(|handoff| handoff.provider == provider)
                        {
                            handoff.models = Some(Vec::new());
                            handoff.model_discovery_error = Some(error);
                        }
                    });
                }
            }
            self.probing.update(|busy| match busy.get_mut(&key) {
                Some(count) if *count > 1 => *count -= 1,
                _ => {
                    busy.remove(&key);
                }
            });
        });
    }

    /// A default level this agent's model lacks goes back to Auto, as the picker shows.
    fn fit(self, tab_id: &str, connection: &str, provider: &ProviderId, found: &ProviderModels) {
        let settings = self.settings.peek();
        let preferred = settings.default_model.as_ref();
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        // The default can change while another provider's probe is in flight.
        let still = tab.status == TabStatus::Draft
            && tab.connection_id == connection
            && hayai::untrack(|| self.draft_provider(&tab)).as_ref() == Some(provider);
        let models = Some(found.models.as_slice());
        self.update_tab(tab_id, |tab| {
            if let Some(handoff) = tab
                .handoff
                .as_mut()
                .filter(|handoff| handoff.provider == *provider)
            {
                handoff.model_discovery_error = None;
                handoff.models = Some(found.models.clone());
                handoff.effort_supported = found.effort_supported;
                (handoff.effort, handoff.fast_mode) = fit_model_settings(
                    handoff.effort.as_ref(),
                    handoff.fast_mode,
                    models,
                    handoff.model.as_deref(),
                );
            } else if still {
                let preferred = preferred
                    .filter(|selection| selection.provider == *provider)
                    .map(|selection| selection.model.as_str());
                let model = resolve_draft_model(tab.model.as_deref(), preferred, models);
                (tab.effort, tab.fast_mode) = fit_model_settings(
                    tab.effort.as_ref(),
                    tab.fast_mode,
                    models,
                    model.as_deref(),
                );
            }
        });
    }

    /// What to warm up while the user writes a new chat's first message, so Enter finds the agent ready.
    pub(crate) fn warm_request(self) -> Option<WarmSessionRequest> {
        let tab = self.active_tab.get()?;
        if self.fixture.get()
            || tab.status != TabStatus::Draft
            || tab.project_id.is_empty()
            || tab.project_id == NO_PROJECT
        {
            return None;
        }
        let provider = self.draft_provider(&tab)?;
        Some(WarmSessionRequest {
            model: self.draft_model(&tab, Some(&provider)),
            connection_id: tab.connection_id.clone(),
            project_id: tab.project_id.clone(),
            mode: tab.draft_mode.clone(),
            effort: Some(tab.effort.clone()),
            provider,
        })
    }

    /// The request that starts a draft, and its model.
    pub(crate) fn draft_request(
        self,
        tab: &Tab,
        provider: &ProviderId,
    ) -> (StartSessionRequest, Option<String>) {
        // No worktree where there can't be one (not a repository, nothing committed), the default included. Unknown
        // yet, the service says why.
        let folder = DirTarget {
            project_id: tab.project_id.clone(),
            chat_id: None,
        };
        let read = self
            .git
            .peek()
            .filter(|read| read.key == target_key(&folder));
        let by_default = self.settings.peek().worktree_by_default;
        let worktree = tab.project_id != NO_PROJECT
            && if tab.connection_id == LOCAL_CONNECTION_ID {
                tab.isolate.unwrap_or(by_default)
                    && worktree_blocker(read.as_ref().map(|read| &read.status)).is_none()
            } else {
                tab.isolate.unwrap_or_else(|| {
                    by_default && allows_work(&self.machines.peek().machines, &tab.connection_id)
                })
            };
        let model = self.draft_model(tab, Some(provider));
        let request = StartSessionRequest {
            execution: tab.execution_hint.clone(),
            provider: provider.clone(),
            project_id: tab.project_id.clone(),
            connection_id: tab.connection_id.clone(),
            model: model.clone(),
            account: tab.account.clone(),
            worktree: worktree.then_some(true),
            // Started in the picked mode, so a server that refuses the default still starts; it answers with the mode it
            // allows when it differs.
            mode: tab.draft_mode.clone(),
            started_by: tab.started_by.clone(),
            spawned_from: tab.spawned_from.clone(),
            pet_studio: tab.pet_studio.clone(),
            ..StartSessionRequest::default()
        };
        (request, model)
    }

    /// A live chat's models, asked of its session. The effort it carries is fitted to its model once they're known.
    pub(crate) fn load_models(self, tab_id: &str, session: &str) {
        let (tab_id, session) = (tab_id.to_owned(), session.to_owned());
        self.ask(self.klein.list_models(&session))
            .then(move |found| {
                self.update_tab(&tab_id, |tab| {
                    if tab.session_id.as_ref() != Some(&session) {
                        return;
                    }
                    match found {
                        Ok(models) => {
                            tab.model_discovery_error = None;
                            (tab.effort, tab.fast_mode) = fit_model_settings(
                                tab.effort.as_ref(),
                                tab.fast_mode,
                                Some(&models),
                                tab.model.as_deref(),
                            );
                            tab.models = Some(models);
                        }
                        Err(error) => {
                            tab.models = Some(Vec::new());
                            tab.model_discovery_error = Some(error);
                        }
                    }
                });
            });
    }

    /// Asks a chat's agent for its models again, after listing them failed.
    pub fn retry_models(self, tab_id: &str) {
        let Some(tab) = self.tab_now(tab_id) else {
            return;
        };
        let Some(session) = &tab.session_id else {
            return;
        };
        if tab.handoff.is_some() {
            self.retry_probe();
            return;
        }
        self.update_tab(tab_id, |tab| {
            tab.model_discovery_error = None;
            tab.models = None;
        });
        self.load_models(tab_id, session);
    }

    /// Asks again for the models of the agent picked on a new chat.
    pub fn retry_probe(self) {
        self.probe_nonce.update(|nonce| *nonce += 1);
    }
}
