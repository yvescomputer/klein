//! What a composer knows: what its chat is at, what is typed and attached, and what is open. Its parts share one `Ctx`.

use hayai::*;
use klein_app::{App, Ask, TabSignals};
use klein_model::composer_attachments::{ComposerNotice, NoticeTone};
use klein_model::composer_context::{item_reference, items_in_text};
use klein_model::held_prompts::awaits_agent;
use klein_model::shared::ipc::{LOCAL_CONNECTION_ID, NO_PROJECT, allowed_mode, allows_more, provider_label};
use klein_model::shared::mentions::{ActiveToken, MentionRange, active_token, find_mentions};
use klein_model::shared::model_names::can_delegate;
use klein_model::shared::references::is_inline_reference;
use klein_model::state::{draft_attachments_id, handoff_blocker};
use klein_wire::*;
use std::{cell::Cell, rc::Rc, sync::Arc};

use crate::vim::Vim;

/// The chat's agent isn't up. What is sent is held for it.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Waiting {
    Starting,
    Failed,
}

/// The agents the model menu offers, and what an error needs to know to say how to go on.
#[derive(Clone, PartialEq, Debug)]
pub(crate) struct Agents {
    pub providers: Option<Arc<Vec<ProviderStatus>>>,
    /// The next message hands the conversation to the agent picked.
    pub handoff: bool,
    pub blocked: Option<String>,
    /// There is an account to pick.
    pub accounts: bool,
    pub account: Option<String>,
    /// By name; none for this computer.
    pub machine: Option<String>,
    pub offline: bool,
}

/// What the chat, the settings and the machines come to for its composer: what React got as properties.
#[derive(Clone, PartialEq, Debug)]
pub(crate) struct View {
    pub chat_id: String,
    pub session_id: String,
    pub connection_id: String,
    pub project_id: String,
    pub running: bool,
    pub disabled: bool,
    pub disabled_reason: Option<String>,
    pub waiting: Option<Waiting>,
    pub start_error: Option<String>,
    pub provider: Option<ProviderId>,
    pub model: Option<String>,
    pub models: Option<Arc<Vec<ModelInfo>>>,
    pub models_error: Option<String>,
    pub models_change: bool,
    pub hidden: Vec<String>,
    pub attachments: bool,
    pub max_bytes: Option<f64>,
    pub effort: Option<ReasoningEffort>,
    pub efforts: bool,
    pub fast: Option<bool>,
    pub mode: PermissionMode,
    pub modes: Option<Vec<PermissionMode>>,
    pub mode_unknown: bool,
    pub mode_choose: bool,
    pub remote: bool,
    pub native_steering: bool,
    pub joins: bool,
    pub history: bool,
    pub files: Option<DirTarget>,
    pub delegates: bool,
    pub agents: Agents,
    /// A new chat without a folder that still needs one.
    pub no_folder: bool,
    /// A new chat is being started.
    pub starting: bool,
}

/// Where a `@` or `/` being typed has led.
#[derive(Clone, PartialEq, Debug)]
pub(crate) struct Found {
    pub target: String,
    pub query: String,
    pub matches: Vec<FileMatch>,
    pub error: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Dragging {
    No,
    Yes,
    Blocked,
}

/// Prompts from the project's other chats: asked for, then here.
#[derive(Clone, PartialEq, Debug)]
pub(crate) struct Elsewhere {
    pub project: String,
    pub prompts: Option<Vec<EarlierPrompt>>,
}

#[derive(Clone, PartialEq, Debug)]
pub(crate) struct OpenPassage {
    pub start: usize,
    pub reference: PassageReference,
    pub pill: Rect,
}

#[derive(Clone, Copy)]
pub(crate) struct Ctx {
    pub app: App,
    pub hero: bool,
    id: Signal<String>,
    pub(crate) alive: Signal<Rc<Cell<bool>>>,
    pub tab: TabSignals,
    pub view: Signal<Arc<View>>,
    /// This tab is the one in front.
    pub active: Signal<bool>,

    /// The field. Its text and cursor are read with `editing`.
    pub field: El,
    /// The composer as a whole, and the box with the field and the buttons.
    pub shell: Signal<Option<El>>,
    /// The page menus must not leave.
    pub pane: Signal<Option<El>>,
    pub pearl: Signal<Option<El>>,
    pub value: Signal<String>,
    pub caret: Signal<usize>,
    pub vim: Signal<Rc<Vim>>,
    pub vim_on: Signal<bool>,
    pub insert_mode: Signal<bool>,
    pub vim_label: Signal<String>,

    pub held: Signal<Vec<ComposerContextItem>>,
    /// What is attached, quoted or mentioned, as the text now stands.
    pub context: Signal<Vec<ComposerContextItem>>,
    pub picked: Signal<Vec<Reference>>,
    pub mention_models: Signal<Arc<Vec<MentionModel>>>,
    pub machines: Signal<Arc<Vec<klein_model::mention_catalog::MachineOption>>>,
    pub mentions: Signal<Vec<MentionRange>>,
    pub chips: Signal<Vec<MentionRange>>,

    pub token: Signal<Option<ActiveToken>>,
    pub menu_open: Signal<bool>,
    pub selected: Signal<usize>,
    pub dismissed: Signal<Option<(bool, usize)>>,
    pub found: Signal<Option<Found>>,
    pub finding: Signal<bool>,
    pub commands: Signal<Option<(String, Arc<Vec<CustomCommand>>)>>,

    pub busy: Signal<bool>,
    pub picking: Signal<bool>,
    pub submitting: Signal<bool>,
    pub expanding: Signal<bool>,
    pub attach_note: Signal<Option<ComposerNotice>>,
    pub send_note: Signal<Option<ComposerNotice>>,
    pub hidden_image: Signal<Option<String>>,
    pub dragging: Signal<Dragging>,
    pub operation: Signal<u64>,

    pub compact: Signal<bool>,
    pub names_mode: Signal<bool>,
    pub stash: Signal<Vec<SavedDraftStash>>,
    pub stash_at: Signal<Option<usize>>,
    pub passage: Signal<Option<OpenPassage>>,
    pub prediction: Signal<Option<(String, String)>>,
    pub completion: Signal<String>,
    pub recall: Signal<Option<usize>>,
    pub elsewhere: Signal<Option<Elsewhere>>,
    /// An Up that came before the other chats' prompts did: the text and place it was pressed at.
    pub up_waits: Signal<Option<(String, Option<usize>)>>,
    pub vim_line: Signal<Option<String>>,
    /// The key that did something in the drawer and is still down.
    pub held_key: Signal<Option<Key>>,
    /// Asked before the composer takes a key.
    pub first: Signal<Option<Rc<dyn Fn(&KeyEvent) -> bool>>>,
    /// Scrolls the conversation with the keys the field has no use for.
    pub thread_keys: Signal<Option<Rc<dyn Fn(Key)>>>,
    /// The text last set by Klein itself, which is no typing of the user's.
    pub put: Signal<Option<String>>,
    /// The reasoning or model menu was asked for from outside.
    pub choose_model: Signal<u64>,
}

fn view_of(app: App, tab: &klein_model::state::Tab, hero: bool, no_items: bool) -> View {
    let connections = app.connections.get();
    let connection = connections.iter().find(|entry| entry.id == tab.connection_id);
    let settings = app.settings.get();
    let offline = connection.is_some_and(|c| c.status != ConnectionStatus::Connected);
    let providers = app.providers.with(|all| all.get(&tab.connection_id).cloned().flatten());
    let modes = connection.and_then(|c| c.permission_modes.clone());
    let max_bytes = connection.and_then(|c| c.max_upload_bytes);
    let hidden = |provider: Option<&ProviderId>| {
        provider.and_then(|p| settings.hidden_models.get(p.as_str()).cloned()).unwrap_or_default()
    };
    if hero {
        let local = connection.is_none_or(|c| c.kind != ConnectionInfoKind::Remote);
        let provider = app.draft_provider(tab);
        let projectless = tab.connection_id == LOCAL_CONNECTION_ID && tab.project_id == NO_PROJECT;
        let here = (!local).then_some(&tab.connection_id);
        let project = app.projects.with(|all| all.iter().any(|p| p.id == tab.project_id && p.connection_id.as_ref() == here));
        let wanted = tab.draft_mode.clone().unwrap_or_else(|| settings.default_mode.clone());
        let runs_in = allowed_mode(modes.as_deref(), &wanted);
        let raised = allows_more(&runs_in, &wanted);
        let models = provider.as_ref().and_then(|p| app.models_for(&tab.connection_id, p));
        let loading = provider.as_ref().is_some_and(|p| app.is_probing(&tab.connection_id, p));
        let starting = tab.status == TabStatus::Starting;
        return View {
            chat_id: draft_attachments_id(&tab.id),
            session_id: String::new(),
            connection_id: tab.connection_id.clone(),
            project_id: tab.project_id.clone(),
            running: false,
            disabled: starting || (!projectless && !project) || provider.is_none(),
            disabled_reason: None,
            waiting: None,
            start_error: None,
            model: app.draft_model(tab, provider.as_ref()),
            models: models.as_ref().map(|m| Arc::new(m.models.clone())).or_else(|| (!loading).then(Arc::default)),
            models_error: provider.as_ref().and_then(|p| app.models_error(&tab.connection_id, p)),
            models_change: provider.is_some(),
            hidden: hidden(provider.as_ref()),
            attachments: provider.is_some(),
            max_bytes,
            effort: tab.effort.clone(),
            efforts: models.as_ref().is_some_and(|m| m.effort_supported),
            fast: tab.fast_mode,
            mode: if raised { wanted } else { runs_in },
            modes,
            mode_unknown: false,
            mode_choose: raised,
            remote: !local,
            native_steering: false,
            joins: false,
            history: false,
            files: (local && project).then(|| DirTarget { project_id: tab.project_id.clone(), chat_id: None }),
            delegates: local && can_delegate(provider.as_ref()),
            agents: Agents {
                providers,
                handoff: false,
                blocked: None,
                accounts: local,
                account: tab.account.clone(),
                machine: if local { None } else { connection.map(|c| c.label.clone()) },
                offline: !local && offline,
            },
            no_folder: !projectless && !project,
            starting,
            provider,
        };
    }
    let handoff = tab.handoff.as_ref();
    let waking = (tab.status == TabStatus::Starting && handoff.is_none()) || tab.status == TabStatus::Cold;
    let failed = tab.status == TabStatus::Error;
    let stored = (tab.chat_id.is_some() || !no_items) && awaits_agent(tab);
    let live = tab.status == TabStatus::Live && !tab.ended;
    let blocked = handoff_blocker(tab).map(str::to_owned);
    let provider = match handoff {
        Some(next) => next.provider.clone(),
        None => tab.provider.clone().unwrap_or(ProviderId::Claude),
    };
    let (model, models, models_error, effort, efforts, fast) = match handoff {
        Some(h) => (h.model.clone(), h.models.clone(), h.model_discovery_error.clone(), h.effort.clone(), h.effort_supported, h.fast_mode),
        None => (tab.model.clone(), tab.models.clone(), tab.model_discovery_error.clone(), tab.effort.clone(), tab.effort_supported, tab.fast_mode),
    };
    View {
        chat_id: tab.chat_id.clone().unwrap_or_default(),
        session_id: tab.session_id.clone().unwrap_or_default(),
        connection_id: tab.connection_id.clone(),
        project_id: tab.project_id.clone(),
        running: tab.running,
        disabled: !stored && (!live || (handoff.is_some() && blocked.is_some())),
        disabled_reason: handoff.and(blocked.clone()),
        waiting: stored.then_some(if waking { Waiting::Starting } else { Waiting::Failed }),
        start_error: (stored && failed).then(|| tab.error.clone().unwrap_or_else(|| "Could not start this session.".into())),
        model,
        models: models.map(Arc::new),
        models_error,
        models_change: handoff.is_some() || tab.model_change_supported,
        hidden: hidden(Some(&provider)),
        attachments: tab.attachments_supported,
        max_bytes,
        effort,
        efforts,
        fast,
        mode: tab.mode.clone(),
        modes,
        mode_unknown: tab.mode_unknown == Some(true),
        mode_choose: false,
        remote: !tab.local,
        native_steering: tab.steering == Some(TabSteering::Native),
        joins: tab.joins_turns == Some(true),
        history: !no_items,
        files: app.target_of(tab).filter(|_| tab.local),
        delegates: tab.local && tab.started_by.is_none() && can_delegate(Some(&provider)),
        agents: Agents {
            providers,
            handoff: true,
            blocked,
            accounts: tab.local && handoff.is_none(),
            account: tab.account.clone(),
            machine: if tab.local { None } else { connection.map(|c| c.label.clone()) },
            offline: !tab.local && offline,
        },
        no_folder: false,
        starting: false,
        provider: Some(provider),
    }
}

impl Ctx {
    /// None when the chat isn't open.
    pub fn new(app: App, tab_id: &str, hero: bool) -> Option<Ctx> {
        let tab = untrack(|| app.tab_signals(tab_id))?;
        let own = tab_id.to_owned();
        let active = memo(move || app.active_tab_id.with(|id| id.as_deref() == Some(own.as_str())));
        let no_items = memo(move || tab.items.with(|items| items.is_empty()));
        let view = memo(move || Arc::new(tab.head.with(|tab| view_of(app, tab, hero, no_items.get()))));

        let head = tab.head.peek();
        // What was typed before this composer replaced another, or before the tab was closed and opened again.
        let reopened = head.reopened.as_ref().and_then(|r| r.draft.clone());
        let initial = reopened.unwrap_or_else(|| app.draft_text(tab_id));
        let buffer = TextBuffer::from(initial.as_str());
        let field = editor(&buffer);
        let editing = field.editing();
        editing.select(initial.len()..initial.len());
        let text = buffer.clone();
        let value = memo(move || text.text().to_string());
        let cursor = editing.clone();
        let caret = memo(move || value.with(|v| floor(v, cursor.cursor())));

        let held = memo(move || tab.head.with(|tab| tab.draft_context.clone().unwrap_or_default()));
        let context = memo(move || held.with(|held| value.with(|v| items_in_text(held, v))));
        let picked = memo(move || held.with(|held| held.iter().filter_map(item_reference).filter(is_inline_reference).collect::<Vec<_>>()));

        let typed = memo(move || value.with(|v| active_token(v, caret.get())));
        let at_open = memo(move || typed.with(|t| t.as_ref().is_some_and(|t| !t.command)) && active.get() && view.with(|v| v.delegates && !v.disabled));
        let mention_models = memo(move || {
            if !view.with(|v| v.delegates) {
                return Arc::default();
            }
            let known = app.models_on(LOCAL_CONNECTION_ID);
            Arc::new(app.settings.with(|s| klein_model::mention_catalog::model_mentions(&known.agents, &s.hidden_models)))
        });
        let machines = memo(move || {
            if !view.with(|v| v.delegates) {
                return Arc::default();
            }
            Arc::new(app.machines.with(|m| klein_model::mention_catalog::machine_options(&m.machines)))
        });
        effect(move || if at_open.get() {
            let project = view.with(|v| v.project_id.clone());
            untrack(|| app.load_models_on(LOCAL_CONNECTION_ID, Some(&project)));
        });
        let mentions = memo(move || value.with(|v| find_mentions(v, &references(picked, mention_models, machines))));
        // The caret in a chip isn't typing a mention, nor is an "@" the quoted words have; a folder's goes on into the folder.
        let token = memo(move || {
            let token = typed.get()?;
            let (caret, all) = (caret.get(), references(picked, mention_models, machines));
            let own = picked.with(Vec::len);
            let inside = mentions.with(|ranges| ranges.iter().any(|r| match &all[r.reference] {
                Reference::PassageReference(_) => token.start >= r.start && token.start < r.end,
                Reference::Mention(Mention::File(file)) if file.directory == Some(true) => false,
                _ => caret > r.start && caret <= r.end && r.reference < own,
            }));
            (token.command || !inside).then_some(token)
        });
        let (stash_at, dismissed) = (signal(None), signal(None));
        let vim_on = memo(move || app.settings.with(|s| s.composer_vim_mode));
        let insert_mode = signal(!vim_on.peek());
        let menu_open = memo(move || {
            stash_at.with(Option::is_none)
                && token.with(|t| t.as_ref().is_some_and(|t| dismissed.get() != Some((t.command, t.start))))
                && !view.with(|v| v.disabled)
                && (!vim_on.get() || insert_mode.get())
        });
        // One still being typed is text until it is picked or passed.
        let chips = memo(move || {
            let typing = if menu_open.get() { token.get().filter(|t| !t.command).map(|t| t.start) } else { None };
            mentions.with(|all| all.iter().filter(|r| Some(r.start) != typing).cloned().collect::<Vec<_>>())
        });
        effect(move || {
            let now = token.with(|t| t.as_ref().map(|t| (t.command, t.start)));
            if dismissed.get().is_some() && dismissed.peek() != now {
                dismissed.set(None);
            }
        });
        let selected = signal(0);
        let words = memo(move || token.with(|t| t.as_ref().map(|t| (t.command, t.start, t.query.clone()))));
        effect(move || {
            words.get();
            selected.set(0);
        });

        let alive = Rc::new(Cell::new(true));
        let gone = alive.clone();
        on_cleanup(move || gone.set(false));
        let ctx = Ctx {
            app, hero, id: signal(tab_id.to_owned()), alive: signal(alive), tab, view, active, field,
            shell: signal(None), pane: signal(None), pearl: signal(None), value, caret, vim: signal(Rc::new(Vim::new())), vim_on, insert_mode, vim_label: signal("Normal".into()),
            held, context, picked, mention_models, machines, mentions, chips, token, menu_open, selected, dismissed,
            found: signal(None), finding: signal(false), commands: signal(None),
            busy: signal(false), picking: signal(false), submitting: signal(false), expanding: signal(false),
            attach_note: signal(None), send_note: signal(None), hidden_image: signal(None), dragging: signal(Dragging::No), operation: signal(0),
            compact: signal(false), names_mode: signal(true), stash: signal(app.stash(tab_id)), stash_at, passage: signal(None),
            prediction: signal(None), completion: signal(String::new()), recall: signal(None), elsewhere: signal(None), up_waits: signal(None), vim_line: signal(None), held_key: signal(None), first: signal(None), thread_keys: signal(None), put: signal(Some(initial)), choose_model: signal(0),
        };
        ctx.follow();
        ctx.follow_menu();
        ctx.follow_completion();
        ctx.follow_prefill();
        Some(ctx)
    }

    /// What goes on by itself as the chat and the text change.
    fn follow(self) {
        let c = self;
        // The draft outlives this composer: a tab switched away from, closed or saved reads it there.
        let first = Cell::new(true);
        effect(move || {
            let text = c.value.get();
            if !first.replace(false) {
                untrack(|| c.app.keep_draft_text(&c.id(), &text));
            }
            // Typing puts away what was said about the message before.
            if c.put.peek().as_ref() != Some(&text) {
                c.put.set(None);
                c.stash_at.set(None);
                c.recall.set(None);
                c.attach_note.set(None);
                c.send_note.set(None);
                untrack(|| c.app.dismiss_dictation_error());
            }
        });
        let session = memo(move || c.view.with(|v| v.session_id.clone()));
        effect(move || {
            session.get();
            c.busy.set(false);
            c.picking.set(false);
            c.attach_note.set(None);
            c.send_note.set(None);
            c.dragging.set(Dragging::No);
            untrack(|| c.operation.update(|n| *n += 1));
        });
        effect(move || if !c.active.get() {
            c.attach_note.set(None);
        });
        effect(move || if !c.active.get() || c.view.with(|v| v.disabled) {
            c.stash_at.set(None);
        });
        effect(move || {
            let messages = c.stash.get();
            untrack(|| c.app.set_stash(&c.id(), messages));
        });
        effect(move || if let Some(open) = c.passage.get() {
            let there = c.opened_passage(&open).is_some();
            if !there || !c.active.get() || c.view.with(|v| v.disabled) || c.submitting.get() {
                c.passage.set(None);
            }
        });
        // Its shortcut only starts and stops dictating. Pressed again while it gets ready or writes, it would throw the
        // words away: Escape and the button do that.
        let first = Cell::new(true);
        effect(move || {
            c.app.dictate_nudge.get();
            if !first.replace(false) && untrack(|| c.can_dictate()) {
                match c.app.dictation.peek().phase {
                    klein_app::DictationPhase::Idle => c.dictate(),
                    _ => c.app.finish_dictation(),
                }
            }
        });
        // `/model`, its shortcut and the palette open the menu of the chat in front.
        let seen = Cell::new(c.app.model_nudge.peek().map(|n| n.nonce));
        effect(move || {
            let nudge = c.app.model_nudge.get().filter(|n| n.tab_id == c.id.peek());
            let Some(nudge) = nudge else { return };
            if seen.replace(Some(nudge.nonce)) != Some(nudge.nonce) {
                untrack(|| c.choose_model.update(|n| *n += 1));
            }
        });
    }

    pub fn id(self) -> String {
        self.id.peek()
    }
    pub fn now(self) -> Arc<View> {
        self.view.peek()
    }
    pub fn editing(self) -> Editing {
        self.field.editing()
    }
    /// Calls `then` with the answer, unless this composer is gone by then.
    pub fn answered<T: 'static>(self, ask: Ask<T>, then: impl FnOnce(Ctx, Result<T, String>) + 'static) {
        let alive = self.alive.peek();
        ask.then(move |answer| if alive.get() { then(self, answer) });
    }
    /// The same, and `gone` with the answer when it is.
    pub fn answered_or<T: 'static>(self, ask: Ask<T>, then: impl FnOnce(Ctx, Result<T, String>) + 'static, gone: impl FnOnce(Result<T, String>) + 'static) {
        let alive = self.alive.peek();
        ask.then(move |answer| if alive.get() { then(self, answer) } else { gone(answer) });
    }
    /// Runs `f` once what is going on now is done, unless this composer is gone by then.
    pub fn soon(self, f: impl FnOnce(Ctx) + 'static) {
        let alive = self.alive.peek();
        let f = Cell::new(Some(f));
        after(std::time::Duration::ZERO, move || if alive.get() && let Some(f) = f.take() { f(self) });
    }

    /// All a word in the text can stand for. `MentionRange::reference` counts in this list, those picked first: they say
    /// exactly which "Astra" was meant.
    pub fn references(self) -> Vec<Reference> {
        references(self.picked, self.mention_models, self.machines)
    }
    pub fn held_passages(self) -> Vec<PassageReference> {
        self.picked.peek().into_iter().filter_map(|r| if let Reference::PassageReference(p) = r { Some(p) } else { None }).collect()
    }
    pub fn opened_passage(self, open: &OpenPassage) -> Option<MentionRange> {
        let all = self.references();
        self.mentions.with(|ranges| ranges.iter().find(|r| r.start == open.start && matches!(&all[r.reference], Reference::PassageReference(p) if p.label == open.reference.label)).cloned())
    }

    pub fn has_text(self) -> bool {
        self.value.with(|v| !v.trim().is_empty())
    }
    pub fn has_draft(self) -> bool {
        self.has_text() || self.context.with(|c| !c.is_empty())
    }
    /// A chat on its own is no message: the service adds those it names only to a text or a file.
    pub fn has_message(self) -> bool {
        self.has_text() || self.context.with(|c| c.iter().any(|item| !matches!(item, ComposerContextItem::ThreadReference(_))))
    }
    pub fn can_dictate(self) -> bool {
        self.active.get() && self.view.with(|v| !v.disabled && v.waiting.is_none()) && !self.submitting.get()
    }
    /// This chat is being dictated to.
    pub fn dictating(self) -> bool {
        let id = self.id.peek();
        self.app.dictation.with(|d| d.active() && d.tab_id.as_deref() == Some(id.as_str()))
    }
    pub fn dictation_error(self) -> Option<String> {
        let id = self.id.peek();
        self.app.dictation.with(|d| d.error.clone().filter(|e| !e.is_empty() && d.tab_id.as_deref().is_none_or(|t| t == id)))
    }
    pub fn files_attached(self) -> Vec<Attachment> {
        files(&self.context.peek())
    }
    pub fn add(self, item: ComposerContextItem) {
        self.app.add_draft_context(&self.id(), item);
    }
    pub fn remove(self, id: &str) {
        self.app.remove_draft_context(&self.id(), id);
    }
    pub fn owner(self) -> AttachmentOwner {
        let v = self.now();
        if self.hero {
            AttachmentOwner::DraftId(AttachmentOwnerDraftId { draft_id: v.chat_id.clone() })
        } else {
            AttachmentOwner::SessionId(AttachmentOwnerSessionId { session_id: v.session_id.clone() })
        }
    }
    pub fn discard(self, file: &Attachment) {
        self.app.discard_attachment(&self.now().chat_id, file).then(|_| ());
    }
    pub fn fail(self, message: impl Into<String>) {
        self.attach_note.set(Some(ComposerNotice::error(message)));
    }
    pub fn warn(self, message: impl Into<String>) -> ComposerNotice {
        ComposerNotice { message: message.into(), tone: NoticeTone::Warning }
    }

    /// The keyboard goes back to the field, unless what is typed there has gone away.
    pub fn back_to_prompt(self) {
        if self.active.peek() {
            self.soon(|c| _ = c.field.focus());
        }
    }
}

fn references(picked: Signal<Vec<Reference>>, models: Signal<Arc<Vec<MentionModel>>>, machines: Signal<Arc<Vec<klein_model::mention_catalog::MachineOption>>>) -> Vec<Reference> {
    let mut all = picked.get();
    all.extend(models.get().iter().map(|m| Reference::Mention(Mention::Model(m.clone()))));
    all.extend(machines.get().iter().map(|m| Reference::Mention(Mention::Machine(m.mention.clone()))));
    all
}

pub(crate) fn files(items: &[ComposerContextItem]) -> Vec<Attachment> {
    items.iter().filter_map(|item| if let ComposerContextItem::Attachment(a) = item { Some(a.attachment.clone()) } else { None }).collect()
}

/// The nearest place at or before `at` where the text can be cut.
pub(crate) fn floor(text: &str, at: usize) -> usize {
    let mut at = at.min(text.len());
    while !text.is_char_boundary(at) {
        at -= 1;
    }
    at
}

pub(crate) fn agent_label(provider: Option<&ProviderId>, or: &str) -> String {
    provider.map_or_else(|| or.to_owned(), |p| provider_label(p).to_owned())
}

/// Reads a signal without following it.
pub(crate) trait Quiet<T> {
    fn with_peek<R>(self, f: impl FnOnce(&T) -> R) -> R;
}
impl<T: 'static> Quiet<T> for Signal<T> {
    fn with_peek<R>(self, f: impl FnOnce(&T) -> R) -> R {
        untrack(|| self.with(f))
    }
}

/// Facts on one line, told apart by room instead of the dot between them: 8 after the first, 10 after the others, as
/// `.fact-dot` has it. What doesn't fit is cut off at the end.
pub(crate) fn facts_line(s: String, t: klein_look::Type, ink: impl Fn() -> Color + Copy + 'static) -> El {
    parted(s.split(" \u{b7} "), (" \u{b7} ", 8.0), t, ink).label(s.clone())
}
/// Parts of one line with room between them, `first` after the first and 10 after the others. `between` is heard there.
pub(crate) fn parted<'a>(parts: impl IntoIterator<Item = &'a str>, (between, first): (&str, f32), t: klein_look::Type, ink: impl Fn() -> Color + Copy + 'static) -> El {
    use klein_look::Typed;
    let line = parts.into_iter().enumerate().fold(Rich::new(), |line, (i, part)| {
        let room = SpanStyle { object: Some((if i == 1 { first } else { 10.0 }, 1.0)), ..SpanStyle::default() };
        if i == 0 { line } else { line.span(between, room) }.span(part, SpanStyle::default())
    });
    rich(line).typed(t).color(ink).one_line().ellipsis(Ellipsis::End).min_w(0.0)
}
