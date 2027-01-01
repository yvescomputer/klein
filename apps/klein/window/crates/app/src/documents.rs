//! `document-host.ts`: which document each chat's Document panel shows, and "Ask about this", which hands a quote or a
//! region's picture to the composer of the chat in front.

use std::collections::HashMap;

use hayai::{Signal, signal};
use klein_model::composer_context::reference_item;
use klein_model::document_links::{
    CHATS_KEY, DocumentPlace, MEMORY_KEY, chat_document, document_key, document_label,
    document_link, passage_quote, recall_place, region_file_name, region_quote, remember_place,
    set_chat_document, with_prefill,
};
use klein_model::panel_surfaces::{Front, PanelAction, SingletonKind, SurfaceKind};
use klein_model::state::{draft_attachments_id, on_start_page};
use klein_model::tab::Tab;
use klein_model::time::now;
use klein_wire::{
    AttachmentOwner, AttachmentOwnerDraftId, AttachmentOwnerSessionId, AttachmentUpload, Bytes,
    DirTarget, Reference, TabStatus,
};

use crate::{App, Nudge};
use crate::ask::Ask;

#[derive(Debug, Clone, PartialEq)]
pub struct DocumentOpen {
    pub path: String,
    /// Where a relative path points; `None` where the chat's files aren't on this machine.
    pub target: Option<DirTarget>,
    pub page: Option<u64>,
    /// Another for each opening, so the same document can be opened again.
    pub nonce: u64,
    /// The path is the file's own by now.
    pub resolved: bool,
}

/// Something in a document to ask about.
#[derive(Debug, Clone, PartialEq)]
pub enum DocumentAsk {
    Text {
        path: String,
        page: u64,
        text: String,
    },
    /// A region, as the PNG the chat gets.
    Region {
        path: String,
        name: String,
        page: u64,
        image: Bytes,
    },
}

pub(crate) struct Documents {
    requests: Signal<HashMap<String, DocumentOpen>>,
}

impl Default for Documents {
    fn default() -> Self {
        Self {
            requests: signal(HashMap::new()),
        }
    }
}

impl App {
    /// The document the chat in front has open.
    pub fn document(self) -> Option<DocumentOpen> {
        let id = self
            .active_tab
            .with(|tab| tab.as_ref().map(|tab| tab.id.clone()))?;
        self.documents
            .requests
            .with(|requests| requests.get(&id).cloned())
    }

    fn set_document(self, tab_id: &str, open: Option<DocumentOpen>) {
        self.documents.requests.update(|requests| match open {
            Some(open) => {
                requests.insert(tab_id.to_owned(), open);
            }
            None => {
                requests.remove(tab_id);
            }
        });
    }

    /// Shows a document in the panel of the chat in front.
    pub fn open_document(self, path: &str, target: Option<DirTarget>, page: Option<u64>) {
        let Some(tab) = self.active_tab.peek() else {
            return;
        };
        let open = DocumentOpen {
            path: path.to_owned(),
            target,
            page,
            nonce: self.next_nonce(),
            resolved: false,
        };
        self.set_document(&tab.id, Some(open));
        self.panel_action(&PanelAction::Show(SingletonKind::Document), None);
    }

    /// From an attachment or a mention: its path counts from the chat's own folder.
    pub fn show_document(self, path: &str, page: Option<u64>) {
        let target = self.active_tab.peek().and_then(|tab| self.target_of(&tab));
        self.open_document(path, target, page);
    }

    /// A link a reply's "Open" asked for: true when it was a PDF or HTML file, now in the panel.
    pub fn open_document_link(self, link: &str, target: &DirTarget) -> bool {
        let Some(document) = document_link(link) else {
            return false;
        };
        self.open_document(&document.path, Some(target.clone()), document.page);
        true
    }

    /// The file turned out to be at this absolute path: it no longer depends on a chat.
    pub fn document_resolved(self, path: &str) {
        let Some(tab) = self.active_tab.peek() else {
            return;
        };
        let requests = self.documents.requests.peek();
        let Some(open) = requests.get(&tab.id) else {
            return;
        };
        if !(open.resolved && open.path == path) {
            let resolved = DocumentOpen {
                path: path.to_owned(),
                target: None,
                // The jump to the page was made. On return the reader's own place counts.
                page: None,
                nonce: open.nonce,
                resolved: true,
            };
            self.set_document(&tab.id, Some(resolved));
        }
        let stored = self.keep.get(CHATS_KEY);
        let next = set_chat_document(&document_key(&tab), Some(path), stored.as_deref(), now());
        self.keep.set(CHATS_KEY, &next);
    }

    pub fn close_document(self) {
        let Some(tab) = self.active_tab.peek() else {
            return;
        };
        let stored = self.keep.get(CHATS_KEY);
        let next = set_chat_document(&document_key(&tab), None, stored.as_deref(), now());
        self.keep.set(CHATS_KEY, &next);
        self.set_document(&tab.id, None);
    }

    /// The Document panel is on screen with nothing open: the chat's last document comes back. And when a draft that
    /// had one becomes a chat, the chat has it.
    pub(crate) fn recall_document(self) {
        let Some(tab) = self.active_tab.peek() else {
            return;
        };
        let stored = self.keep.get(CHATS_KEY);
        if let Some(open) = self.documents.requests.peek().get(&tab.id) {
            if open.resolved {
                let key = document_key(&tab);
                let next = set_chat_document(&key, Some(&open.path), stored.as_deref(), now());
                if chat_document(&key, stored.as_deref()).as_ref() != Some(&open.path) {
                    self.keep.set(CHATS_KEY, &next);
                }
            }
            return;
        }
        if self.active_panel.peek().front()
            != Some(Front::Tab(SurfaceKind::One(SingletonKind::Document)))
        {
            return;
        }
        if let Some(path) = chat_document(&document_key(&tab), stored.as_deref()) {
            let open = DocumentOpen {
                path,
                target: None,
                page: None,
                nonce: self.next_nonce(),
                resolved: false,
            };
            self.set_document(&tab.id, Some(open));
        }
    }

    pub(crate) fn prune_documents(self, ids: &[String]) {
        let requests = self.documents.requests;
        if requests.peek().keys().any(|id| !ids.contains(id)) {
            requests.update(|requests| requests.retain(|id, _| ids.contains(id)));
        }
    }

    /// Where a document was being read.
    pub fn document_place(self, path: &str) -> Option<DocumentPlace> {
        recall_place(path, self.keep.get(MEMORY_KEY).as_deref())
    }

    pub fn keep_document_place(self, path: &str, place: &DocumentPlace) {
        let stored = self.keep.get(MEMORY_KEY);
        let next = remember_place(path, place, stored.as_deref(), now());
        self.keep.set(MEMORY_KEY, &next);
    }

    /// The folder a chat's agent works in, to name a file inside it by its relative path.
    pub fn folder_of(self, tab: &Tab) -> Option<String> {
        let worktree = tab.worktree.as_ref().map(|worktree| worktree.path.clone());
        let execution = tab
            .execution
            .as_ref()
            .map(|execution| execution.cwd.clone());
        let projects = self.projects.peek();
        execution
            .or(worktree)
            .or_else(|| tab.scratch_dir.clone())
            .or_else(|| {
                let project = projects
                    .iter()
                    .find(|project| project.id == tab.project_id)?;
                Some(project.path.clone())
            })
    }

    /// Quotes something in a chat's message: a reply, an answer of a side chat, the question a visualization thought of.
    /// What is typed stays as it is, and the thread goes to its end.
    pub fn refer_to(self, tab_id: &str, text: &str) {
        self.add_draft_context(tab_id, reference_item(&Reference::Text(text.to_owned())));
        self.focus_composer.update(|asked| *asked += 1);
        self.quote_nudge.set(Some(Nudge {
            tab_id: tab_id.to_owned(),
            text: text.to_owned(),
            nonce: self.next_nonce(),
        }));
    }

    /// Hands the chat in front a passage or a region. Fails with why it can't.
    pub fn ask_about(self, asked: DocumentAsk) -> Ask<()> {
        let Some(tab) = self.active_tab.peek() else {
            return Ask::ready(Err("Open a chat to ask about this.".to_owned()));
        };
        let folder = self.folder_of(&tab);
        match asked {
            DocumentAsk::Text { path, page, text } => {
                let label = document_label(&path, folder.as_deref());
                let quote = Reference::Text(passage_quote(&text, label, page));
                self.update_tab(&tab.id, |tab| {
                    tab.prefill = Some(with_prefill(
                        tab.prefill.as_ref(),
                        vec![quote],
                        vec![],
                        now(),
                    ));
                });
                Ask::ready(Ok(()))
            }
            DocumentAsk::Region {
                path,
                name,
                page,
                image,
            } => {
                if !tab.attachments_supported {
                    return Ask::ready(Err("This chat can't take images.".to_owned()));
                }
                // A new chat's files wait under its draft until its first prompt starts it.
                let owner = if on_start_page(&tab) {
                    AttachmentOwner::DraftId(AttachmentOwnerDraftId {
                        draft_id: draft_attachments_id(&tab.id),
                    })
                } else if let Some(session) = tab
                    .session_id
                    .clone()
                    .filter(|_| tab.status == TabStatus::Live)
                {
                    AttachmentOwner::SessionId(AttachmentOwnerSessionId {
                        session_id: session,
                    })
                } else {
                    let why = "This chat isn't running; send it a message first.";
                    return Ask::ready(Err(why.to_owned()));
                };
                let staged = self.ask(self.klein.stage_attachment(
                    &owner,
                    &AttachmentUpload {
                        name: region_file_name(&name, page),
                        mime_type: "image/png".to_owned(),
                        data: image,
                        ..AttachmentUpload::default()
                    },
                ));
                let label = document_label(&path, folder.as_deref()).to_owned();
                self.run_for(async move {
                    let attachment = staged.await?;
                    let quote = Reference::Text(region_quote(&label, page));
                    self.update_tab(&tab.id, |tab| {
                        tab.prefill = Some(with_prefill(
                            tab.prefill.as_ref(),
                            vec![quote],
                            vec![attachment],
                            now(),
                        ));
                    });
                    Ok(())
                })
            }
        }
    }
}
