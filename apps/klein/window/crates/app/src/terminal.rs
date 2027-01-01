//! Shells in the side panel, here or on another computer. The shell and its screen stay while the panel is hidden or the
//! chat is out of sight; closing the terminal or its chat, or moving the chat to another folder, ends it.

use std::any::Any;
use std::cell::{Cell, RefCell};
use std::collections::{HashSet, VecDeque};
use std::rc::Rc;

use hayai::{Scope, Signal, scope, signal};
use klein_model::panel_surfaces::{SingletonKind, Surface};
use klein_model::shared::ipc::NO_PROJECT;
use klein_model::tab::Tab;
use klein_wire::*;
use serde_json::json;

use crate::App;
use crate::words::target_key;

/// The most sent in one piece, in the units the service counts in.
const PACKET: usize = 32 * 1024;

/// How a shell ended.
#[derive(Debug, Clone, PartialEq)]
pub enum ShellEnd {
    Failed(String),
    Exited(f64),
}

/// Shows what the shell printed, and calls back once it has: a screen that is behind holds the shell up.
pub type ShellWrite = Rc<dyn Fn(&str, Box<dyn FnOnce()>)>;

struct Inner {
    app: App,
    /// The shell's id while it runs.
    id: RefCell<Option<String>>,
    stopped: Cell<bool>,
    size: Cell<(u16, u16)>,
    write: RefCell<Option<ShellWrite>>,
    /// Typed and not sent yet.
    pending: RefCell<VecDeque<String>>,
    writing: Cell<bool>,
    screen: RefCell<Option<Rc<dyn Any>>>,
    opened: Signal<Option<MachineTerminalOpenResult>>,
    end: Signal<Option<ShellEnd>>,
    _owns: Scope,
}

/// A shell in the panel.
#[derive(Clone)]
pub struct Shell(Rc<Inner>);

impl PartialEq for Shell {
    fn eq(&self, other: &Self) -> bool {
        Rc::ptr_eq(&self.0, &other.0)
    }
}

impl Shell {
    fn open(
        app: App,
        mut destination: MachineTerminalOpenParams,
        cols: u16,
        rows: u16,
        write: ShellWrite,
    ) -> Self {
        let ((opened, end), owns) = scope(|| (signal(None), signal(None)));
        let shell = Self(Rc::new(Inner {
            app,
            id: RefCell::default(),
            stopped: Cell::new(false),
            size: Cell::new((cols, rows)),
            write: RefCell::new(Some(write)),
            pending: RefCell::default(),
            writing: Cell::new(false),
            screen: RefCell::default(),
            opened,
            end,
            _owns: owns,
        }));
        match &mut destination {
            MachineTerminalOpenParams::ConnectionId(at) => {
                (at.cols, at.rows) = (cols.into(), rows.into())
            }
            MachineTerminalOpenParams::Target(at) => {
                (at.cols, at.rows) = (cols.into(), rows.into())
            }
            MachineTerminalOpenParams::Unknown(_) => {}
        }
        let own = shell.clone();
        app.run(async move {
            if let Err(error) = own.follow(&destination, (cols, rows)).await {
                own.fail(error);
            }
        });
        shell
    }

    /// The folder and the shell's name, once it runs.
    pub fn opened(&self) -> Option<MachineTerminalOpenResult> {
        self.0.opened.get()
    }

    pub fn end(&self) -> Option<ShellEnd> {
        self.0.end.get()
    }

    /// Whatever draws it, kept with it while it isn't on screen.
    pub fn screen(&self) -> Option<Rc<dyn Any>> {
        self.0.screen.borrow().clone()
    }

    pub fn keep_screen(&self, screen: Rc<dyn Any>) {
        *self.0.screen.borrow_mut() = Some(screen);
    }

    /// What is typed. Nothing typed before the shell runs reaches it.
    pub fn input(&self, text: &str) {
        if self.0.id.borrow().is_none() || text.is_empty() || self.0.opened.peek().is_none() {
            return;
        }
        self.0.pending.borrow_mut().push_back(text.to_owned());
        if self.0.writing.replace(true) {
            return;
        }
        let own = self.clone();
        self.0.app.run(async move {
            // Keys typed while a write is out go together in the next.
            while let Some((id, data)) = own.next_packet() {
                let params = MachineTerminalWriteParams { id, data };
                if let Err(error) = own
                    .0
                    .app
                    .ask(own.0.app.klein.machines_terminal_write(&params))
                    .await
                {
                    own.fail(error);
                }
            }
            own.0.writing.set(false);
        });
    }

    fn next_packet(&self) -> Option<(String, String)> {
        let id = self.0.id.borrow().clone()?;
        let mut pending = self.0.pending.borrow_mut();
        let all: String = pending.drain(..).collect();
        if all.is_empty() {
            return None;
        }
        // Never between the halves of a letter, which a char has whole.
        let mut length = 0;
        let cut = all.char_indices().find_map(|(at, letter)| {
            length += letter.len_utf16();
            (length > PACKET).then_some(at)
        });
        let Some(cut) = cut else {
            return Some((id, all));
        };
        pending.push_back(all[cut..].to_owned());
        Some((id, all[..cut].to_owned()))
    }

    pub fn resize(&self, cols: u16, rows: u16) {
        if self.0.size.replace((cols, rows)) == (cols, rows) || self.0.opened.peek().is_none() {
            return;
        }
        self.send_size();
    }

    fn send_size(&self) {
        let Some(id) = self.0.id.borrow().clone() else {
            return;
        };
        let (cols, rows) = self.0.size.get();
        let params = MachineTerminalResizeParams {
            cols: cols.into(),
            rows: rows.into(),
            id,
        };
        let own = self.clone();
        self.0
            .app
            .ask(self.0.app.klein.machines_terminal_resize(&params))
            .then(move |done| {
                if let Err(error) = done {
                    own.fail(error);
                }
            });
    }

    /// Ends the shell.
    pub fn close(&self) {
        self.0.stopped.set(true);
        // The screen's own closure may hold the shell.
        self.0.write.borrow_mut().take();
        if let Some(id) = self.0.id.borrow_mut().take() {
            self.0.app.tell(
                self.0
                    .app
                    .klein
                    .machines_terminal_close(&MachineTerminalCloseParams { id }),
            );
        }
    }

    fn fail(&self, error: String) {
        if !self.0.stopped.get() {
            self.close();
            self.0.end.set(Some(ShellEnd::Failed(error)));
        }
    }

    async fn follow(
        &self,
        destination: &MachineTerminalOpenParams,
        size: (u16, u16),
    ) -> Result<(), String> {
        let app = self.0.app;
        let opened = app
            .ask(app.klein.machines_terminal_open(destination))
            .await?;
        let id = opened.id.clone();
        *self.0.id.borrow_mut() = Some(id.clone());
        if self.0.stopped.get() {
            self.close();
            return Ok(());
        }
        if self.0.size.get() != size {
            self.send_size();
        }
        self.0.opened.set(Some(opened));
        let params = MachineTerminalReadParams { id };
        while !self.0.stopped.get() {
            let read = app.ask(app.klein.machines_terminal_read(&params)).await?;
            if self.0.stopped.get() {
                break;
            }
            if read.exit_code.is_some() {
                // The host has already dropped its handle. The last of it stays on the screen.
                self.0.id.borrow_mut().take();
            }
            let write = self.0.write.borrow().clone();
            if let Some(write) = write.filter(|_| !read.data.is_empty()) {
                let (tell, shown) = crate::ask::Ask::<()>::pair();
                write(&read.data, Box::new(move || tell.tell(Ok(()))));
                _ = shown.await;
            }
            if let Some(code) = read.exit_code.filter(|_| !self.0.stopped.get()) {
                self.0.stopped.set(true);
                self.0.end.set(Some(ShellEnd::Exited(code)));
            }
        }
        Ok(())
    }
}

/// The folder a chat's shell and commands run in, or its project's id.
pub fn run_folder(target: &DirTarget, tab: &Tab) -> String {
    let own = tab.execution.as_ref().map(|execution| &execution.cwd);
    own.or(tab.worktree.as_ref().map(|worktree| &worktree.path))
        .cloned()
        .unwrap_or_else(|| {
            if target.project_id == NO_PROJECT {
                target_key(target)
            } else {
                target.project_id.clone()
            }
        })
}

impl App {
    /// One shell per chat and starting folder, here or on another computer. A draft keeps it when it becomes a chat.
    fn shell_of(self, tab: &Tab) -> Option<(String, MachineTerminalOpenParams)> {
        if let Some(target) = hayai::untrack(|| self.target_of(tab)) {
            let key = json!([tab.id, run_folder(&target, tab)]).to_string();
            let at = MachineTerminalOpenParamsTarget {
                target,
                ..MachineTerminalOpenParamsTarget::default()
            };
            return Some((key, MachineTerminalOpenParams::Target(at)));
        }
        let chat = tab.chat_id.as_ref().filter(|_| !tab.local)?;
        let cwd = tab.execution.as_ref().map(|execution| &execution.cwd);
        let at = MachineTerminalOpenParamsConnectionId {
            connection_id: tab.connection_id.clone(),
            chat_id: Some(chat.clone()),
            ..MachineTerminalOpenParamsConnectionId::default()
        };
        let key = json!([tab.id, tab.connection_id, chat, cwd]).to_string();
        Some((key, MachineTerminalOpenParams::ConnectionId(at)))
    }

    /// The shell of a chat, when one was opened.
    pub fn shell(self, tab_id: &str) -> Option<Shell> {
        let (key, _) = self.shell_of(&*self.tab_now(tab_id)?)?;
        self.shells.borrow().get(&key).cloned()
    }

    /// Starts the shell of a chat, in place of one that ended. `None` when the chat has no folder.
    pub fn open_shell(
        self,
        tab_id: &str,
        cols: u16,
        rows: u16,
        write: ShellWrite,
    ) -> Option<Shell> {
        let (key, at) = self.shell_of(&*self.tab_now(tab_id)?)?;
        let shell = Shell::open(self, at, cols, rows, write);
        let before = self.shells.borrow_mut().insert(key, shell.clone());
        if let Some(before) = before {
            before.close();
        }
        Some(shell)
    }

    /// A shell on a paired computer, for its own window. Whoever asked closes it.
    pub fn open_machine_shell(
        self,
        connection: &str,
        cols: u16,
        rows: u16,
        write: ShellWrite,
    ) -> Shell {
        let at = MachineTerminalOpenParamsConnectionId {
            connection_id: connection.to_owned(),
            ..MachineTerminalOpenParamsConnectionId::default()
        };
        Shell::open(
            self,
            MachineTerminalOpenParams::ConnectionId(at),
            cols,
            rows,
            write,
        )
    }

    /// Ends the shells whose chat or folder is gone, and those closed in the panel.
    pub(crate) fn prune_terminals(self) {
        if self.shells.borrow().is_empty() {
            return;
        }
        let keep: HashSet<String> = self
            .tabs_now()
            .iter()
            .filter(|tab| {
                let panel = self.panels.borrow().get(Some(&tab.id));
                panel
                    .surfaces
                    .iter()
                    .any(|surface| *surface == Surface::One(SingletonKind::Run))
            })
            .filter_map(|tab| Some(self.shell_of(tab)?.0))
            .collect();
        let mut gone = Vec::new();
        self.shells.borrow_mut().retain(|key, shell| {
            let stays = keep.contains(key);
            if !stays {
                gone.push(shell.clone());
            }
            stays
        });
        for shell in gone {
            shell.close();
        }
    }

    pub(crate) fn close_terminals(self) {
        for shell in self.shells.take().into_values() {
            shell.close();
        }
    }
}
