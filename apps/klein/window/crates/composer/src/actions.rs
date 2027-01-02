//! What the composer does: picks a suggestion, attaches, sends, stashes, recalls and takes dictated words.

use hayai::*;
use klein_app::{App, SendHow};
use klein_model::composer_attachments::*;
use klein_model::composer_context::*;
use klein_model::item_words::{BUILTINS, BuiltinCommand, custom_command_name, draft_builtins};
use klein_model::items::TimelineItem;
use klein_model::js;
use klein_model::mention_catalog::{MachineOption, match_machines, match_models};
use klein_model::model_list::{find_model, model_name, organize_models};
use klein_model::prompt_history::*;
use klein_model::shared::ipc::LOCAL_CONNECTION_ID;
use klein_model::shared::mentions::*;
use klein_model::shared::passages::*;
use klein_model::shared::references::{inline_label, is_inline_reference, thread_reference};
use klein_model::state::match_score;
use klein_model::thread_mentions::{ThreadOption, match_threads, thread_label};
use klein_wire::*;
use std::{path::PathBuf, sync::Arc, time::Duration};

use crate::state::*;

#[derive(Clone, PartialEq, Debug)]
pub(crate) enum Suggestion {
    Model(MentionModel),
    Machine(MachineOption),
    Thread(ThreadOption),
    File(FileMatch),
    Builtin(BuiltinCommand),
    Custom { command: CustomCommand, name: String },
}

#[derive(Clone, Copy, PartialEq)]
pub(crate) enum How {
    Plain,
    /// At once, into a running turn too, and on to the next chat.
    Away,
    /// After the running turn, also where Enter puts it into that turn.
    Queue,
}

/// `/name` and what follows it.
fn command(text: &str) -> Option<(&str, &str)> {
    let rest = js::trim(text).strip_prefix('/')?;
    let end = rest.find(js::is_space).unwrap_or(rest.len());
    (end > 0).then(|| (&rest[..end], js::trim(&rest[end..])))
}

/// What is dictated, with a space on either side where the words there need one.
pub(crate) fn spaced(text: &str, before: &str, after: &str) -> String {
    let opens = |c: char| js::is_space(c) || "([{\u{201c}\u{2018}\u{ab}\u{bf}\u{a1}".contains(c);
    let quote = |s: &str| {
        let mut back = s.chars().rev();
        back.next().is_some_and(|c| "\"'`".contains(c)) && back.next().is_none_or(js::is_space)
    };
    let lead = if before.is_empty() || before.ends_with(opens) || quote(before) { "" } else { " " };
    let closes = |c: char| js::is_space(c) || ".,;:!?)]}\u{201d}\u{2019}\u{bb}\"'`\u{2026}".contains(c);
    let trail = if after.is_empty() || after.starts_with(closes) { "" } else { " " };
    format!("{lead}{text}{trail}")
}

/// The references of a queued message that its edited text still has, or never needed.
fn queued_items(entry: &QueuedPrompt, text: &str) -> Vec<ComposerContextItem> {
    let mut all = vec![];
    for reference in references_after_edit(text, entry.references.as_deref().unwrap_or_default()) {
        add_context_item(&mut all, reference_item(&reference));
    }
    for file in &entry.attachments {
        add_context_item(&mut all, attachment_item(file.clone()));
    }
    items_in_text(&all, text)
}

impl Ctx {
    // ---- the text ----

    /// Other text, which is no edit of the user's: undo doesn't bring the old back.
    pub fn set_text(self, text: &str, caret: usize) {
        self.put.set(Some(text.to_owned()));
        self.editing().buffer().set(text);
        self.editing().select(caret..caret);
    }
    /// An edit as if the user had typed it.
    pub fn replace(self, start: usize, end: usize, with: &str) {
        self.editing().buffer().replace(start..end, with);
        let at = start + with.len();
        self.editing().select(at..at);
    }
    fn replace_token(self, with: &str) {
        let Some(token) = self.token.peek() else { return };
        let caret = self.caret.peek().max(token.start);
        self.replace(token.start, caret, with);
    }

    /// Puts a mention where its `@query` was, and keeps what it stands for beside the text.
    fn insert_mention(self, reference: Reference) {
        let value = self.value.peek();
        let after = value[self.caret.peek()..].starts_with(js::is_space);
        let goes_on = matches!(&reference, Reference::Mention(Mention::File(f)) if f.directory == Some(true));
        let label = inline_label(&reference).unwrap_or_default();
        self.replace_token(&format!("@{label}{}", if after || goes_on { "" } else { " " }));
        self.add(reference_item(&reference));
    }

    /// Where text put in at the cursor goes, for a cursor at `at`.
    fn insertion_point(self, mut at: usize) -> usize {
        let value = self.value.peek();
        // Vim's cursor is on a character, so at the end of a line the end is one further.
        if self.vim_on.peek() && !self.insert_mode.peek()
            && let Some(c) = value[at..].chars().next().filter(|c| *c != '\n')
        {
            let next = at + c.len_utf8();
            if next == value.len() || value[next..].starts_with('\n') {
                at = next;
            }
        }
        self.mentions.with_peek(|all| all.iter().find(|r| at > r.start && at < r.end).map_or(at, |r| r.end))
    }

    /// Puts words at the cursor, a space either side of them. With `focus` it is an edit Undo takes back.
    pub fn insert_at_cursor(self, text: &str, focus: bool) {
        let value = self.value.peek();
        let at = self.insertion_point(floor(&value, untrack(|| self.editing().selection()).end));
        let lead = if at == 0 || value[..at].ends_with(js::is_space) { "" } else { " " };
        let inserted = format!("{lead}{text} ");
        let end = if value[at..].starts_with(' ') { at + 1 } else { at };
        self.stash_at.set(None);
        self.recall.set(None);
        if focus && !self.now().disabled && !self.submitting.peek() {
            self.field.focus();
            return self.replace(at, end, &inserted);
        }
        let next = format!("{}{inserted}{}", &value[..at], &value[end..]);
        self.set_text(&next, at + inserted.len());
    }

    pub fn dictated(self, text: &str) {
        let value = self.value.peek();
        let s = untrack(|| self.editing().selection());
        let (mut start, mut end) = if js::is_blank(&value) { (0, value.len()) } else { (floor(&value, s.start), floor(&value, s.end)) };
        if start == end {
            start = self.insertion_point(end);
            end = start;
        }
        self.field.focus();
        self.replace(start, end, &spaced(text, &value[..start], &value[end..]));
    }
    pub fn dictate(self) {
        let phase = self.app.dictation.peek().phase;
        match phase {
            klein_app::DictationPhase::Idle => {
                let c = self;
                self.app.start_dictation(&self.id(), move |_, text| c.dictated(&text));
            }
            klein_app::DictationPhase::Recording => self.app.finish_dictation(),
            _ => self.app.cancel_dictation(),
        }
    }

    // ---- passages quoted in the text ----

    pub fn quote_passage(self, text: &str, note: Option<&str>, focus: bool) {
        let passage = passage_reference(text, note, &self.held_passages());
        let label = passage.label.clone();
        self.add(reference_item(&Reference::PassageReference(passage)));
        self.insert_at_cursor(&label, focus);
    }
    pub fn note_passage(self, open: &OpenPassage, note: &str) {
        let Some(at) = untrack(|| self.opened_passage(open)) else { return };
        if js::trim(note) == open.reference.note.as_deref().unwrap_or_default() {
            return;
        }
        // The passage as it was stays with the composer too, for undo.
        let next = passage_reference(&open.reference.text, Some(note), &self.held_passages());
        let label = next.label.clone();
        self.add(reference_item(&Reference::PassageReference(next)));
        self.field.focus();
        self.replace(at.start, at.end, &label);
    }
    pub fn remove_passage(self, open: &OpenPassage) {
        let Some(at) = untrack(|| self.opened_passage(open)) else { return };
        let value = self.value.peek();
        // With the space after it, when there is one before it or it starts the line.
        let spaced = value[at.end..].starts_with(' ') && (at.start == 0 || value[..at.start].ends_with(js::is_space));
        self.field.focus();
        self.replace(at.start, at.end + usize::from(spaced), "");
        self.passage.set(None);
    }

    // ---- suggestions ----

    pub fn builtins(self) -> Vec<BuiltinCommand> {
        let fast = self.view.with(|v| v.provider == Some(ProviderId::Codex));
        let all: Vec<BuiltinCommand> = if self.hero { draft_builtins().cloned().collect() } else { BUILTINS.to_vec() };
        all.into_iter().filter(|c| fast || c.name != "fast").collect()
    }
    /// The project's own; none while they load. A remote chat's folder can't be read from here, so it has none.
    pub fn project_commands(self) -> Option<Arc<Vec<CustomCommand>>> {
        let Some(project) = self.view.with(|v| v.files.as_ref().map(|f| f.project_id.clone())) else { return Some(Arc::default()) };
        self.commands.with(|c| c.as_ref().filter(|(own, _)| *own == project).map(|(_, list)| list.clone()))
    }
    /// Rows for an earlier query stay while the next one loads if it only narrows it.
    pub fn file_rows(self) -> Option<Found> {
        let query = self.token.with(|t| t.as_ref().filter(|t| !t.command).map(|t| t.query.clone()))?;
        let target = self.view.with(|v| target_key(v.mentions.as_ref()));
        self.found.with(|f| f.as_ref().filter(|f| f.target == target && query.starts_with(&f.query)).cloned())
    }
    pub fn files_current(self) -> bool {
        self.view.with(|v| v.mentions.is_none())
            || !self.finding.get() && self.file_rows().is_some_and(|f| self.token.with(|t| t.as_ref().is_some_and(|t| t.query == f.query)))
    }
    pub fn suggested(self) -> Vec<Suggestion> {
        let Some(token) = self.token.get().filter(|_| self.menu_open.get()) else { return vec![] };
        if !token.command {
            let own = self.view.with(|v| v.chat_id.clone());
            let mut all: Vec<Suggestion> = self.mention_models.with(|m| match_models(m, &token.query)).into_iter().map(Suggestion::Model).collect();
            all.extend(self.machines.with(|m| match_machines(m, &token.query)).into_iter().map(Suggestion::Machine));
            all.extend(match_threads(&self.app.thread_options(), &token.query, Some(own.as_str()).filter(|id| !id.is_empty())).into_iter().map(Suggestion::Thread));
            all.extend(self.file_rows().into_iter().flat_map(|f| f.matches).map(Suggestion::File));
            return all;
        }
        let builtins = self.builtins();
        let mut scored: Vec<(f64, Suggestion)> = builtins.iter().filter_map(|c| {
            let score = match_score(&token.query, c.name);
            (score > 0.0).then(|| (score + 50.0, Suggestion::Builtin(c.clone())))
        }).collect();
        for command in self.project_commands().iter().flat_map(|l| l.iter()) {
            let name = custom_command_name(command, &builtins);
            let score = match_score(&token.query, &name).max(match_score(&token.query, &command.name));
            if score > 0.0 {
                scored.push((score, Suggestion::Custom { command: command.clone(), name }));
            }
        }
        scored.sort_by(|a, b| b.0.total_cmp(&a.0));
        scored.into_iter().take(40).map(|(_, s)| s).collect()
    }

    /// Reads the files and commands the menu is about.
    pub(crate) fn follow_menu(self) {
        let c = self;
        let wants = memo(move || {
            let query = c.token.with(|t| t.as_ref().filter(|t| !t.command).map(|t| t.query.clone())).filter(|_| c.menu_open.get())?;
            Some((c.view.with(|v| v.mentions.clone())?, query))
        });
        let wait = std::cell::RefCell::new(None::<Timer>);
        let generation = signal(0_u64);
        effect(move || {
            let asked = wants.get();
            // Even the same words in the same folder are a new search after a dismissal or edit.
            let request = generation.peek() + 1;
            generation.set(request);
            if let Some(timer) = wait.take() {
                timer.stop();
            }
            let Some((target, query)) = asked else {
                // A later mention starts clean rather than flashing this one's list.
                c.found.set(None);
                c.finding.set(false);
                return;
            };
            c.finding.set(true);
            let timer = after(Duration::from_millis(70), move || {
                let key = target_key(Some(&target));
                c.answered(c.app.list_files(&target, &query), move |c, answer| {
                    if generation.peek() != request {
                        return;
                    }
                    let (matches, error) = match answer {
                        Ok(matches) => (matches, None),
                        Err(e) => (vec![], Some(error_text(&e))),
                    };
                    c.found.set(Some(Found { target: key, query, matches, error }));
                    c.finding.set(false);
                });
            });
            wait.replace(Some(timer));
        });
        // Read again each time the menu opens, so new files show up and another folder's never do.
        let wanted = memo(move || (c.menu_open.get() && c.token.with(|t| t.as_ref().is_some_and(|t| t.command))).then(|| c.view.with(|v| v.files.as_ref().map(|f| f.project_id.clone()))).flatten());
        effect(move || if let Some(project) = wanted.get() {
            c.answered(untrack(|| c.app.list_commands(&project)), move |c, list| c.commands.set(Some((project, Arc::new(list.unwrap_or_default())))));
        });
    }

    fn run_builtin(self, name: &str, args: &str) {
        match self.app.run_builtin(&self.id(), name, args) {
            // The draft is cleared only once a built-in has run; otherwise it stays, with the reason.
            Ok(()) => {
                self.set_text("", 0);
                self.send_note.set(None);
            }
            Err(why) => self.send_note.set(Some(self.warn(why))),
        }
    }

    /// Tab completes a built-in's name rather than running it, as Enter does.
    pub fn pick(self, suggestion: &Suggestion, complete: bool) {
        match suggestion {
            Suggestion::Model(m) => self.insert_mention(Reference::Mention(Mention::Model(m.clone()))),
            Suggestion::Machine(m) => self.insert_mention(Reference::Mention(Mention::Machine(m.mention.clone()))),
            Suggestion::Thread(t) => {
                let picked = self.picked.peek();
                let known = picked.iter().find(|r| matches!(r, Reference::ThreadReference(known) if known.thread == t.id)).and_then(|r| inline_label(r)).map(str::to_owned);
                let taken: Vec<String> = picked.iter().filter_map(|r| inline_label(r).map(str::to_owned)).collect();
                let label = known.unwrap_or_else(|| thread_label(&t.title, &taken));
                self.insert_mention(thread_reference(&t.id, &t.title, Some(&label)));
            }
            Suggestion::File(file) => {
                // Both the pointer and the keyboard can reach rows kept from an earlier query.
                if !untrack(|| self.files_current()) {
                    return;
                }
                let named = mention_for(file);
                let label = js::trim_end(&named).trim_start_matches('@').to_owned();
                // A folder with a space keeps its quote open to go on into it: no chip until something in it is picked.
                if file.directory && label.starts_with('"') {
                    self.replace_token(&format!("@{label}"));
                } else {
                    self.insert_mention(Reference::Mention(Mention::File(MentionFile { label, path: file.path.clone(), directory: file.directory.then_some(true) })));
                }
            }
            Suggestion::Builtin(c) if c.argument.is_none() && !complete => self.run_builtin(c.name, ""),
            Suggestion::Builtin(c) => self.replace_token(&format!("/{} ", c.name)),
            Suggestion::Custom { name, .. } => self.replace_token(&format!("/{name} ")),
        }
    }

    // ---- sending ----

    /// What is typed, with one of the project's own commands written out, unless the agent runs it itself.
    fn expanded(self, typed: &str, list: &[CustomCommand]) -> String {
        let Some((name, args)) = command(typed) else { return typed.to_owned() };
        match find_custom_command(list, name) {
            // A namespaced one is written out too: under its bare name Claude Code may run its own built-in instead.
            Some(custom) if self.now().provider != Some(ProviderId::Claude) || !custom.read_by_claude || custom.name != name => expand_command(custom, args),
            _ => typed.to_owned(),
        }
    }

    /// What goes out for `typed`, `text` being that with its command written out, and what goes with it.
    fn payload(self, typed: &str, text: &str, items: &[ComposerContextItem], picked: &[Reference]) -> PromptInput {
        let censors = self.app.settings.peek().censor_swear_words;
        let words = |part: &str| -> String { if censors { klein_app::censor(part) } else { part.to_owned() } };
        let refs: Vec<Reference> = items.iter().filter_map(item_reference).collect();
        // A passage's comment is in its label too; the passage itself is the agent's.
        let mut cleaned: Vec<(String, PassageReference)> = vec![];
        let sent: Vec<ComposerContextItem> = items.iter().map(|item| {
            let Some(reference) = item_reference(item).filter(|_| censors) else { return item.clone() };
            match reference {
                Reference::PassageReference(p) if p.note.is_some() => {
                    let taken: Vec<PassageReference> = cleaned.iter().map(|(_, p)| p.clone()).collect();
                    let next = passage_reference(&p.text, p.note.as_deref().map(&words).as_deref(), &taken);
                    cleaned.push((p.label, next.clone()));
                    reference_item(&Reference::PassageReference(next))
                }
                Reference::TextNote(mut t) => {
                    t.note = words(&t.note);
                    reference_item(&Reference::TextNote(t))
                }
                _ => item.clone(),
            }
        }).collect();
        let relabel = |part: &str| replace_passages_and_words(part, &refs, |p| cleaned.iter().find(|(old, _)| *old == p.label).map_or_else(|| p.label.clone(), |(_, new)| new.label.clone()), |part: &str| words(part));
        // Names typed out in full count as much as picked ones.
        let mut all = picked.to_vec();
        all.extend(self.mention_models.peek().iter().map(|m| Reference::Mention(Mention::Model(m.clone()))));
        all.extend(self.machines.peek().iter().map(|m| Reference::Mention(Mention::Machine(m.mention.clone()))));
        let written: Vec<Reference> = mentions_in(typed, &all).into_iter().filter(|i| *i >= picked.len()).map(|i| all[i].clone()).collect();
        build_composer_payload(&sent, &relabel(text), Some(&relabel(typed)), &written)
    }

    /// Saves an edited message that waits. The answer is whether it was still there.
    pub fn save_queued(self, entry: &QueuedPrompt, typed: &str, then: impl FnOnce(Ctx, Result<bool, String>) + 'static) {
        let (entry, typed) = (entry.clone(), typed.to_owned());
        let is_command = command(&typed).is_some();
        let send = move |c: Ctx, list: &[CustomCommand]| {
            let items = queued_items(&entry, &typed);
            let picked: Vec<Reference> = items.iter().filter_map(item_reference).filter(is_inline_reference).collect();
            let mut input = c.payload(&typed, &c.expanded(&typed, list), &items, &picked);
            input.from = entry.from.clone();
            c.answered(c.app.edit_queued(&c.id(), &entry.turn_id, input), then);
        };
        match untrack(|| self.project_commands()) {
            Some(list) => send(self, &list),
            None if !is_command => send(self, &[]),
            None => {
                let project = self.now().files.as_ref().map(|f| f.project_id.clone()).unwrap_or_default();
                self.answered(self.app.list_commands(&project), move |c, list| send(c, &list.unwrap_or_default()));
            }
        }
    }
    pub fn queued_missed(self, entry: &QueuedPrompt, text: &str) {
        self.app.queued_edit_missed(&self.id(), text, &item_references(&queued_items(entry, text)));
    }

    /// Enter puts the message into the running turn. An agent runs its own slash commands as turns of their own, so those
    /// wait for this one to end.
    pub fn joins(self) -> bool {
        self.view.with(|v| v.running && v.joins) && self.value.with(|v| !command(v).is_some_and(|(name, _)| !name.contains('/')))
    }

    pub fn submit(self, how: How) {
        let value = self.value.peek();
        if let Some((name, args)) = command(&value) {
            // Klein's own commands never reach the agent; custom ones are written out unless the agent runs them itself.
            if untrack(|| self.builtins()).iter().any(|c| c.name == name) {
                return self.run_builtin(name, args);
            }
            let Some(list) = untrack(|| self.project_commands()) else {
                // A pasted command never opened the menu, so its list may not be read yet.
                if self.expanding.peek() {
                    return;
                }
                self.expanding.set(true);
                // Locked like a send, so what goes out is what is in the box.
                self.submitting.set(true);
                let project = self.now().files.as_ref().map(|f| f.project_id.clone()).unwrap_or_default();
                return self.answered(self.app.list_commands(&project), move |c, list| {
                    let list = Arc::new(list.unwrap_or_default());
                    c.expanding.set(false);
                    c.submitting.set(false);
                    c.commands.set(Some((project, list.clone())));
                    c.send_typed(how, &value, &c.expanded(&value, &list));
                });
            };
            return self.send_typed(how, &value, &self.expanded(&value, &list));
        }
        self.send_typed(how, &value, &value);
    }

    fn send_typed(self, how: How, value: &str, text: &str) {
        let input = self.payload(value, text, &self.context.peek(), &self.picked.peek());
        if (input.text.is_empty() && input.attachments.is_empty()) || self.now().disabled || self.busy.peek() || self.submitting.peek() {
            return;
        }
        let joins = untrack(|| self.joins());
        self.submitting.set(true);
        self.attach_note.set(None);
        self.send_note.set(None);
        // Files picked while it sends stay for the next message.
        let sent: Vec<String> = self.held.peek().iter().filter_map(|i| i.id().map(|id| id.to_string())).collect();
        let (app, id) = (self.app, self.id());
        let (away, typing) = (how == How::Away, self.field.is_focused());
        let gone_id = id.clone();
        let took = move |app: App, id: &str, sent: &[String]| {
            for item in sent {
                app.remove_draft_context(id, item);
            }
        };
        let gone_sent = sent.clone();
        let done = move |c: Ctx, answer: Result<bool, String>| {
            let out = matches!(answer, Ok(true));
            match answer {
                Ok(true) => {
                    c.set_text("", 0);
                    took(c.app, &c.id(), &sent);
                }
                Ok(false) => {}
                Err(e) => c.send_note.set(Some(ComposerNotice::error(error_text(&e)))),
            }
            c.submitting.set(false);
            // Sent with the button: the next follow-up is typed straight away.
            if !typing && c.active.peek() {
                c.field.focus();
            }
            // Only once it is out: a message that failed keeps the user here, with why.
            if away && out {
                c.app.leave_sent(&c.id());
            }
        };
        // The first message of a new chat takes its page away, and the composer with it.
        let gone = move |answer: Result<bool, String>| if matches!(answer, Ok(true)) {
            app.keep_draft_text(&gone_id, "");
            took(app, &gone_id, &gone_sent);
            if away {
                app.leave_sent(&gone_id);
            }
        };
        if self.hero {
            return self.answered_or(app.send_from_draft(&id, input), done, gone);
        }
        let how = SendHow { steer: away, join: joins && how == How::Plain };
        self.answered_or(app.send(&id, input, how), move |c, a| done(c, a.map(|()| true)), move |a| gone(a.map(|()| true)));
    }

    // ---- files ----

    /// Why files can't be attached now. The most particular first: a chat that is still waking can't take files yet,
    /// whatever its agent turns out to support.
    pub fn block_reason(self) -> Option<String> {
        let v = self.view.get();
        if v.disabled || v.waiting.is_some() {
            return Some(if !self.hero { "Files can be attached once the chat is running." } else if v.no_folder { "Choose a folder first." } else if v.provider.is_none() { "Pick an agent first." } else { "Wait for the chat to start." }.into());
        }
        if self.busy.get() || self.picking.get() || self.submitting.get() {
            return Some("Wait for the current attachment operation to finish.".into());
        }
        (!v.attachments).then(|| format!("{} doesn't accept attachments.", agent_label(v.provider.as_ref(), "This agent")))
    }

    /// Takes files the service has staged. Those of an operation that was given up are thrown away.
    fn settle(self, operation: u64, staged: Vec<Attachment>) {
        if operation != self.operation.peek() {
            return staged.iter().for_each(|f| self.discard(f));
        }
        // The draft as it is now: tiles may have been removed or sent while the dialog was open.
        let plan = plan_adoption(&self.files_attached(), &staged);
        plan.discard.iter().for_each(|f| self.discard(f));
        for file in plan.keep {
            self.add(attachment_item(file));
        }
        self.attach_note.set(plan.notice);
    }
    /// A dialog left open, behind Klein or forgotten, no longer holds the composer.
    pub fn abandon_pick(self) {
        self.operation.update(|n| *n += 1);
        self.picking.set(false);
    }
    fn begin(self) -> u64 {
        self.operation.update(|n| *n += 1);
        self.attach_note.set(None);
        self.operation.peek()
    }
    fn staged<T: 'static>(self, flag: Signal<bool>, operation: u64, ask: klein_app::Ask<T>, all: fn(T) -> Vec<Attachment>) {
        let chat = self.now().chat_id.clone();
        let app = self.app;
        self.answered_or(ask, move |c, answer| {
            let current = operation == c.operation.peek();
            match answer {
                Ok(files) => c.settle(operation, all(files)),
                Err(e) if current => c.fail(error_text(&e)),
                Err(_) => {}
            }
            if current {
                flag.set(false);
            }
        }, move |answer| for file in answer.map(all).unwrap_or_default() {
            app.discard_attachment(&chat, &file).then(|_| ());
        });
    }
    pub fn pick_files(self) {
        if self.picking.peek() {
            return self.abandon_pick();
        }
        if untrack(|| self.block_reason()).is_some() {
            return;
        }
        let operation = self.begin();
        self.picking.set(true);
        self.staged(self.picking, operation, self.app.pick_attachments(&self.owner()), |files| files);
    }
    fn import(self, paths: &[String]) {
        let operation = self.begin();
        self.busy.set(true);
        self.staged(self.busy, operation, self.app.import_attachments(&self.owner(), paths), |files| files);
    }
    /// Files from outside: dropped, or copied in a file manager.
    pub fn take_files(self, paths: &[PathBuf]) {
        let named: Vec<PickedFile> = paths.iter().map(|p| PickedFile {
            name: p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
            size: std::fs::metadata(p).map_or(0.0, |m| m.len() as f64),
            ..PickedFile::default()
        }).collect();
        if let Some(at) = paths.iter().position(|p| std::fs::metadata(p).is_err()) {
            return self.attach_note.set(Some(unreadable(&named[at].name)));
        }
        match files_to_stage(&named, &self.files_attached(), self.now().max_bytes) {
            Ok(fresh) => self.import(&fresh.iter().map(|i| paths[*i].to_string_lossy().into_owned()).collect::<Vec<_>>()),
            Err(notice) => self.attach_note.set(Some(notice)),
        }
    }
    fn take_picture(self, bytes: &[u8]) {
        let mime = match bytes {
            [0xff, 0xd8, ..] => "image/jpeg",
            [b'G', b'I', b'F', ..] => "image/gif",
            [b'R', b'I', b'F', b'F', ..] => "image/webp",
            _ => "image/png",
        };
        let file = PickedFile { name: String::new(), mime_type: mime.into(), size: bytes.len() as f64 };
        if let Err(notice) = files_to_stage(std::slice::from_ref(&file), &self.files_attached(), self.now().max_bytes) {
            return self.attach_note.set(Some(notice));
        }
        let operation = self.begin();
        self.busy.set(true);
        let upload = AttachmentUpload { name: staged_name(&file, 0), mime_type: mime.into(), data: bytes.to_vec().into() };
        let ask = self.app.stage_attachment(&self.owner(), &upload);
        self.staged(self.busy, operation, ask, |file| vec![file]);
    }

    /// True when the paste was files, and not text for the field.
    pub fn paste(self, pasted: &Pasted) -> bool {
        if let Pasted::Text(text) = pasted {
            let paths = klein_model::shared::file_uris::file_uri_paths(text);
            if paths.is_empty() {
                return false;
            }
            if let Some(why) = untrack(|| self.block_reason()) {
                _ = why;
                return false;
            }
            self.take_files(&paths.iter().map(PathBuf::from).collect::<Vec<_>>());
            return true;
        }
        if let Some(why) = untrack(|| self.block_reason()) {
            self.fail(why);
            return true;
        }
        match pasted {
            Pasted::Files(paths) => self.take_files(paths),
            Pasted::Image(bytes) => self.take_picture(bytes),
            Pasted::Text(_) => {}
        }
        true
    }

    pub fn dropped(self, paths: &[PathBuf]) {
        self.dragging.set(Dragging::No);
        let (folders, files): (Vec<PathBuf>, Vec<PathBuf>) = paths.iter().cloned().partition(|p| p.is_dir());
        let blocked = untrack(|| self.block_reason());
        // A folder is only words in the message, so it needs no more than a message box in use.
        let mentionable = !folders.is_empty() && !self.now().disabled && !self.submitting.peek();
        let rest = move |c: Ctx, notice: Option<ComposerNotice>| {
            match blocked {
                Some(why) if !files.is_empty() || !mentionable => c.fail(why),
                _ if !files.is_empty() => c.take_files(&files),
                _ => c.attach_note.set(None),
            }
            if notice.is_some() && c.attach_note.peek().is_none() {
                c.attach_note.set(notice);
            }
        };
        if !mentionable {
            return rest(self, None);
        }
        let v = self.now();
        let remote = if self.hero { v.connection_id != LOCAL_CONNECTION_ID } else { v.files.is_none() };
        if remote {
            let names: Vec<String> = folders.iter().map(|p| p.file_name().unwrap_or_default().to_string_lossy().into_owned()).collect();
            return rest(self, Some(folders_elsewhere(&names)));
        }
        let paths: Vec<String> = folders.iter().map(|p| p.to_string_lossy().into_owned()).collect();
        self.answered(self.app.place_folders(v.files.as_ref(), &paths), move |c, answer| match answer {
            Ok(placed) => {
                let named: Vec<(String, Option<Mention>)> = placed.iter().map(|p| folder_text(&p.path, p.inside)).collect();
                for mention in named.iter().filter_map(|(_, m)| m.clone()) {
                    c.add(reference_item(&Reference::Mention(mention)));
                }
                // The text as it is now, not as it was at the drop.
                c.insert_at_cursor(&named.into_iter().map(|(t, _)| t).collect::<Vec<_>>().join(" "), true);
                // After the note the change to the text clears.
                c.soon(move |c| rest(c, None));
            }
            Err(e) => rest(c, Some(ComposerNotice::error(error_text(&e)))),
        });
    }

    pub fn remove_item(self, id: &str) {
        let item = self.context.peek().iter().find(|i| i.id().is_some_and(|own| own == id)).cloned();
        self.remove(id);
        let Some(ComposerContextItem::Attachment(item)) = item else { return };
        self.attach_note.set(None);
        let file = item.attachment;
        self.answered(self.app.discard_attachment(&self.now().chat_id, &file), move |c, answer| if let Err(e) = answer {
            c.add(attachment_item(file));
            c.fail(error_text(&e));
        });
    }

    /// Set while the model can't read the pictures attached: what to say, and for which of them.
    pub fn image_warning(self) -> Option<(String, String)> {
        let name = self.view.with(|v| {
            let list = organize_models(v.models.as_ref()?);
            let shown = find_model(&list, v.model.as_deref()).cloned().or_else(|| if v.model.is_none() { list.fallback.clone() } else { None })?;
            // Not knowing isn't a no: most agents don't say.
            (shown.supports_images == Some(false)).then(|| model_name(&shown).to_string())
        })?;
        let images: Vec<String> = self.context.with(|c| files(c)).into_iter().filter(|f| f.kind == AttachmentKind::Image).map(|f| f.path).collect();
        let says = format!("{name} can't read images.");
        Some((says.clone(), if images.is_empty() { String::new() } else { format!("{says}\n{}", images.join("\n")) }))
    }

    // ---- earlier prompts ----

    fn look_elsewhere(self) {
        let v = self.now();
        if v.project_id.is_empty() {
            return self.elsewhere.set(None);
        }
        // A held key asks once.
        if self.elsewhere.with_peek(|e| e.as_ref().is_some_and(|e| e.project == v.project_id && e.prompts.is_none())) {
            return;
        }
        let project = v.project_id.clone();
        self.elsewhere.set(Some(Elsewhere { project: project.clone(), prompts: None }));
        self.answered(self.app.earlier_prompts(&project, &v.chat_id), move |c, answer| {
            if c.elsewhere.with_peek(|e| e.as_ref().is_none_or(|e| e.project != project)) {
                return;
            }
            c.elsewhere.set(Some(Elsewhere { project, prompts: Some(answer.unwrap_or_default()) }));
            if let Some((text, at)) = c.up_waits.peek() {
                c.up_waits.set(None);
                if c.value.peek() == text && c.recall.peek() == at {
                    c.recall_prompt(Recall::Older);
                }
            }
        });
    }
    fn earlier(self) -> Vec<EarlierPrompt> {
        self.elsewhere.peek().and_then(|e| e.prompts).unwrap_or_default()
    }
    fn history(self) -> Vec<String> {
        if self.hero { vec![] } else { self.tab.items.with_peek(|items| prompt_history(items).to_vec()) }
    }
    fn recall_prompt(self, way: Recall) -> bool {
        let (history, earlier) = (self.history(), self.earlier());
        let Some((at, text)) = recall_step(&with_earlier(&history, &earlier), self.recall.peek(), way) else { return false };
        // A recalled prompt that ends in a mention or a command doesn't open the menu, or it would take over Up, Down and
        // Enter.
        self.dismissed.set(active_token(&text, text.len()).map(|t| (t.command, t.start)));
        let passages: Vec<Reference> = if at.is_none_or(|at| at < history.len()) {
            self.sent_passages()
        } else {
            earlier.iter().find(|p| p.text == text).and_then(|p| p.passages.clone()).unwrap_or_default().into_iter().map(Reference::PassageReference).collect()
        };
        for range in find_passages(&text, &passages) {
            self.add(reference_item(&passages[range.reference]));
        }
        self.set_text(&text, text.len());
        self.recall.set(at);
        true
    }
    /// The passages the chat's own prompts quote.
    fn sent_passages(self) -> Vec<Reference> {
        self.tab.items.with_peek(|items| items.iter().filter_map(|i| match &**i {
            TimelineItem::User(u) => u.references.clone(),
            TimelineItem::Steer(s) => s.references.clone(),
            _ => None,
        }).flatten().filter(|r| matches!(r, Reference::PassageReference(_))).collect())
    }
    /// Up in an empty composer brings back the last prompt, and Up and Down then walk the history while the caret is on
    /// the edge line. True when the key was that.
    pub fn walk_history(self, older: bool) -> bool {
        let value = self.value.peek();
        let s = untrack(|| self.editing().selection());
        let edge = if older { !value[..floor(&value, s.start)].contains('\n') } else { !value[floor(&value, s.end)..].contains('\n') };
        let trail = with_earlier(&self.history(), &self.earlier());
        let recalled = self.recall.peek().is_some_and(|at| trail.iter().rev().nth(at) == Some(&value));
        if !edge || !(recalled || older && value.is_empty()) {
            return false;
        }
        if !recalled {
            self.recall.set(None);
            self.look_elsewhere();
        }
        if self.recall_prompt(if older { Recall::Older } else { Recall::Newer }) {
            return true;
        }
        // The other chats' prompts are on their way: this Up goes on once they are here.
        if older && self.elsewhere.with_peek(|e| e.as_ref().is_some_and(|e| e.prompts.is_none())) {
            self.up_waits.set(Some((value, self.recall.peek())));
            return true;
        }
        false
    }

    // ---- messages set aside ----

    pub fn stash_disabled(self) -> bool {
        self.view.with(|v| v.disabled) || self.submitting.get() || self.picking.get() || self.busy.get()
    }
    fn apply_stash(self, next: Vec<SavedDraftStash>, text: &str, start: usize, end: usize) {
        self.stash_at.set(None);
        self.stash.set(next);
        self.set_text(text, start);
        self.recall.set(None);
        self.attach_note.set(None);
        self.send_note.set(None);
        self.editing().select(floor(text, start)..floor(text, end));
        if self.active.peek() {
            self.field.focus();
        }
    }
    pub fn stash_draft(self) {
        if !self.active.peek() || untrack(|| self.stash_disabled()) {
            return;
        }
        let kept = self.stash.peek();
        if !untrack(|| self.has_draft()) {
            return match &kept[..] {
                [only] => self.restore_stashed(only.clone()),
                _ => self.stash_at.set(if self.stash_at.peek().is_none() { Some(0) } else { None }),
            };
        }
        let value = self.value.peek();
        let s = untrack(|| self.editing().selection());
        let message = SavedDraftStash {
            id: format!("stash-{}", klein_model::time::now() as u64 * 1000 + kept.len() as u64),
            context: App::stash_context(&self.context.peek()),
            owner: self.now().chat_id.clone(),
            created_at: klein_model::time::now(),
            start: js::units_at(&value, s.start) as f64,
            end: js::units_at(&value, s.end) as f64,
            text: value,
        };
        // Taken away without throwing the files out. They still belong to the tab.
        for item in self.held.peek() {
            if let Some(id) = item.id() {
                self.remove(id);
            }
        }
        let mut next = vec![message];
        next.extend(kept);
        self.apply_stash(next, "", 0, 0);
    }
    pub fn restore_stashed(self, message: SavedDraftStash) {
        if !self.active.peek() || untrack(|| self.stash_disabled()) {
            return;
        }
        let incoming = App::stashed_context(&message);
        let has_files = incoming.iter().any(|i| matches!(i, ComposerContextItem::Attachment(_)));
        if message.owner == self.now().chat_id || !has_files {
            return self.put_back(message, incoming);
        }
        if self.now().waiting.is_some() {
            return self.attach_note.set(Some(self.warn("Its files can be attached once the chat is running.")));
        }
        let operation = self.begin();
        self.submitting.set(true);
        self.answered(self.app.adopt_stash(&message, &self.now().session_id), move |c, answer| {
            c.submitting.set(false);
            match answer {
                Ok(files) if operation != c.operation.peek() => {
                    for file in files {
                        if let ComposerContextItem::Attachment(a) = file {
                            c.discard(&a.attachment);
                        }
                    }
                }
                Ok(context) => c.put_back(message, context),
                Err(e) => c.fail(error_text(&e)),
            }
        });
    }
    fn put_back(self, message: SavedDraftStash, incoming: Vec<ComposerContextItem>) {
        for item in incoming {
            let there = self.files_attached();
            match &item {
                ComposerContextItem::Attachment(a) if there.iter().any(|f| same_attachment(f, &a.attachment)) => {
                    if !there.iter().any(|f| f.path == a.attachment.path) {
                        self.discard(&a.attachment);
                    }
                }
                _ => self.add(item),
            }
        }
        let rest: Vec<SavedDraftStash> = self.stash.peek().into_iter().filter(|m| m.id != message.id).collect();
        let value = self.value.peek();
        if js::is_blank(&value) {
            let (start, end) = (js::byte_at(&message.text, message.start as usize), js::byte_at(&message.text, message.end as usize));
            return self.apply_stash(rest, &message.text, start, end);
        }
        let both = if message.text.is_empty() { value } else { format!("{}\n\n{}", js::trim_end(&value), message.text) };
        self.apply_stash(rest, &both, both.len(), both.len());
    }
    pub fn delete_stashed(self, id: &str) {
        if untrack(|| self.stash_disabled()) {
            return;
        }
        let mut all = self.stash.peek();
        let Some(at) = all.iter().position(|m| m.id == id) else { return };
        self.app.discard_stash(&all.remove(at));
        self.stash_at.set((!all.is_empty()).then(|| self.stash_at.peek().unwrap_or(0).min(all.len().max(1) - 1)));
        self.stash.set(all);
        self.field.focus();
    }

    /// The last exchange, when a follow-up to it may be suggested.
    fn follow_up(self) -> Option<(String, String, String)> {
        if self.hero || !self.app.settings.with(|s| s.composer_suggestions) {
            return None;
        }
        let done = self.tab.head.with(|t| t.completed_turn_id.clone())?;
        self.tab.items.with(|items| {
            let all: Vec<_> = items.iter().collect();
            let origin = all.iter().rev().find_map(|i| if let TimelineItem::User(u) = &***i { Some(u) } else { None })?;
            // A message steered into the turn heads the rest of it.
            let at = all.iter().rposition(|i| matches!(&***i, TimelineItem::User(_) | TimelineItem::Steer(_)))?;
            let (text, from) = match &**all[at] {
                TimelineItem::User(u) => (&u.text, &u.from),
                TimelineItem::Steer(s) => (&s.text, &s.from),
                _ => return None,
            };
            if from.is_some() || origin.turn_id.as_ref() != Some(&done) {
                return None;
            }
            let reply = all[at..].iter().rev().find_map(|i| if let TimelineItem::Assistant(a) = &***i { Some(a) } else { None })?;
            (!reply.streaming && !js::is_blank(text) && !js::is_blank(&reply.text)).then(|| (reply.id.clone(), text.clone(), reply.text.clone()))
        })
    }
    /// Asks once for what the user may want to say next, and offers the rest of it while they type it.
    pub(crate) fn follow_completion(self) {
        let c = self;
        let follow = memo(move || c.follow_up());
        let can = memo(move || {
            !c.dictating() && c.stash_at.with(Option::is_none) && c.active.get() && c.view.with(|v| !v.disabled && !v.running) && !c.submitting.get()
                && c.tab.head.with(|t| t.queue.is_empty() && t.prefill.is_none()) && c.context.with(Vec::is_empty) && !c.picking.get() && !c.busy.get()
        });
        let asked = std::cell::RefCell::new(String::new());
        effect(move || {
            let Some((id, prompt, reply)) = follow.get().filter(|_| can.get()) else { return };
            if c.value.with(|v| !v.is_empty()) || *asked.borrow() == id {
                return;
            }
            asked.replace(id.clone());
            // Without one, the usual hint stays.
            c.answered(untrack(|| c.app.suggest_follow_up(&prompt, &reply)), move |c, answer| if let Ok(Some(text)) = answer && !text.is_empty() {
                c.prediction.set(Some((id, text)));
            });
        });
        effect(move || {
            let rest = c.prediction.with(|p| {
                let (id, text) = p.as_ref()?;
                if !can.get() || !c.insert_mode.get() || c.menu_open.get() || follow.with(|f| f.as_ref().is_none_or(|f| f.0 != *id)) {
                    return None;
                }
                c.value.with(|v| (c.caret.get() == v.len() && v.len() < text.len() && text.is_char_boundary(v.len()) && text[..v.len()].to_lowercase() == v.to_lowercase()).then(|| text[v.len()..].to_owned()))
            });
            c.completion.set(rest.unwrap_or_default());
        });
    }

    /// Words put into the composer from elsewhere: after them stays what was typed already.
    pub(crate) fn follow_prefill(self) {
        let c = self;
        let wanted = memo(move || c.tab.head.with(|t| t.prefill.clone()));
        effect(move || if let Some(p) = wanted.get() {
            untrack(|| {
                let value = c.value.peek();
                let typed = if js::is_blank(&value) || value == p.text { "" } else { &value };
                let next = match (typed, p.text.as_str()) {
                    ("", text) => text.to_owned(),
                    (typed, "") => typed.to_owned(),
                    (typed, text) => format!("{text}\n\n{typed}"),
                };
                for reference in p.references.iter().flatten() {
                    c.add(reference_item(reference));
                }
                for file in p.attachments.iter().flatten() {
                    c.add(attachment_item(file.clone()));
                }
                c.app.clear_prefill(&c.id());
                let quiet = p.quiet == Some(true);
                let end = value.len().saturating_sub(c.editing().selection().end);
                let caret = if quiet { floor(&next, next.len().saturating_sub(end)) } else if p.text.is_empty() { next.len() } else { p.text.len() };
                c.set_text(&next, caret);
                // A tab in the background gets it too, without taking the keyboard from the one in front.
                if !quiet && c.active.peek() {
                    c.field.focus();
                }
            });
        });
    }
}

pub(crate) fn target_key(target: Option<&DirTarget>) -> String {
    target.map_or_else(String::new, |t| format!("{}:{}", t.project_id, t.chat_id.as_deref().unwrap_or_default()))
}
