//! `bodies.ts` and the store of `tool-images.ts`: long texts cut from saved rows, and the images tools looked at. Both
//! are read when they are first shown.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

use klein_model::bodies::KeptBodies;
use klein_model::shared::timeline_rows::Bodies;
use klein_wire::{Body, DirTarget, ToolImage};

use crate::App;
use crate::ask::{Ask, Tell};

/// Pictures kept this session; the oldest go past it.
const MAX_IMAGES: usize = 200;

#[derive(Default)]
pub(crate) struct BodyStore(RefCell<KeptBodies>);

enum Kept {
    Waiting(Vec<Tell<Option<Arc<ToolImage>>>>),
    Here(Option<Arc<ToolImage>>),
}

/// Pictures by the row that shows them: an agent that rewrites a file and reads it again sees each version in its own.
#[derive(Default)]
pub(crate) struct Images {
    kept: HashMap<String, Kept>,
    order: Vec<String>,
}

impl App {
    /// The long texts of a cut row, followed by what draws it. They are asked for when they aren't here; empty ones
    /// mean they couldn't be read, and the row shows what it has.
    pub fn body(self, id: f64) -> Option<Arc<Body>> {
        self.bodies_version.get();
        let found = self.bodies.0.borrow_mut().want(id as u64);
        if found.is_none() {
            // Everything asked for at once goes in one request.
            self.soon("bodies", 0.0, |app| app.ask_bodies());
        }
        found
    }

    fn ask_bodies(self) {
        let ids = self.bodies.0.borrow_mut().take_asked();
        if ids.is_empty() {
            return;
        }
        self.read_bodies(ids.clone()).then(move |bodies| {
            let bodies = bodies.unwrap_or_default();
            self.bodies.0.borrow_mut().answered(&ids, bodies);
            self.bodies_version.update(|version| *version += 1);
        });
    }

    /// Long texts by id, for find, which needs all of a chat's.
    pub fn read_bodies(self, ids: Vec<f64>) -> Ask<Bodies> {
        let asked = self.ask(self.klein.timeline_bodies(&ids));
        self.run_for(async move {
            Ok(asked
                .await?
                .0
                .into_iter()
                .map(|(seq, body)| (seq as u64, body))
                .collect())
        })
    }

    /// The picture a tool looked at, as it was when its row first showed it. `None` when there is none to show.
    pub fn tool_image(
        self,
        row_id: &str,
        target: &DirTarget,
        path: &str,
    ) -> Ask<Option<Arc<ToolImage>>> {
        let (tell, ask) = Ask::pair();
        let mut images = self.images.borrow_mut();
        match images.kept.get_mut(row_id) {
            Some(Kept::Here(image)) => return Ask::ready(Ok(image.clone())),
            Some(Kept::Waiting(waiting)) => {
                waiting.push(tell);
                return ask;
            }
            None => {}
        }
        images
            .kept
            .insert(row_id.to_owned(), Kept::Waiting(vec![tell]));
        images.order.push(row_id.to_owned());
        while images.order.len() > MAX_IMAGES {
            let oldest = images.order.remove(0);
            if let Some(Kept::Waiting(waiting)) = images.kept.remove(&oldest) {
                for tell in waiting {
                    tell.tell(Ok(None));
                }
            }
        }
        drop(images);
        let row = row_id.to_owned();
        self.ask(self.klein.read_tool_image(target, path))
            .then(move |answer| {
                let image = answer.as_ref().ok().cloned().flatten().map(Arc::new);
                let mut images = self.images.borrow_mut();
                let waiting = match images.kept.get_mut(&row) {
                    // The chat's computer was out of reach: the row asks again when it is next shown.
                    Some(_) if answer.is_err() => {
                        images.order.retain(|id| *id != row);
                        images.kept.remove(&row)
                    }
                    Some(kept) => Some(std::mem::replace(kept, Kept::Here(image.clone()))),
                    None => None,
                };
                drop(images);
                if let Some(Kept::Waiting(waiting)) = waiting {
                    for tell in waiting {
                        tell.tell(Ok(image.clone()));
                    }
                }
            });
        ask
    }
}
