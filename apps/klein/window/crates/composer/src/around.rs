//! What a composer needs from the page it stands on. Everything left out is then not offered.

use hayai::*;
use klein_model::agents::AgentEntry;
use klein_model::items::Item;
use std::rc::Rc;

/// Draws an agent's steps as the thread does.
pub type Steps = Rc<dyn Fn(Vec<Item>, bool) -> El>;

/// Puts a passage of the conversation in the message: its words, a note on it, and whether to go to the field.
pub type Quote = Rc<dyn Fn(&str, Option<&str>, bool)>;

#[derive(Clone, Default)]
pub struct Around {
    /// Menus stay inside it; without one, inside the window.
    pub pane: Option<El>,
    /// Scrolls the conversation with the keys the field has no use for: pages, and its ends.
    pub keys: Option<Rc<dyn Fn(Key)>>,
    /// Shows an agent at its place in the conversation.
    pub show_agent: Option<Rc<dyn Fn(&AgentEntry)>>,
    pub steps: Option<Steps>,
    /// The context card is pinned beside the column, and lists the agents and the checklist there instead of here.
    pub docked: Option<Signal<bool>>,
    /// Given the way to quote a passage, while there is a composer to put it in.
    pub quote: Option<Signal<Option<Quote>>>,
    /// Told how high the composer is, for the thread to leave as much free under its last line.
    pub height: Option<Signal<f32>>,
}
