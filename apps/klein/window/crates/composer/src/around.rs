//! What a composer needs from the page it stands on. Everything left out is then not offered.

use hayai::*;
use klein_model::agents::AgentEntry;
use klein_model::items::Item;
use std::rc::Rc;

/// Draws an agent's steps as the thread does; the signal says whether it is still at them.
pub type Steps = Rc<dyn Fn(Signal<Vec<Item>>, Signal<bool>) -> El>;

/// Draws the agents of a run of many, as the thread does.
pub type RunAgents = Rc<dyn Fn(Signal<Item>) -> El>;

/// Puts a passage of the conversation in the message: its words, a note on it, and whether to go to the field.
pub type Quote = Rc<dyn Fn(&str, Option<&str>, bool)>;

/// Where a pet can stand on a composer: how much further in from the right, and how far below the top, because of the stash.
#[derive(Clone, Copy)]
pub struct Edge {
    pub beside: Signal<f32>,
    pub down: Signal<f32>,
}

#[derive(Clone, Default)]
pub struct Around {
    /// Menus stay inside it, and files dropped anywhere on it are for the composer; without one, inside the window and on the
    /// composer.
    pub pane: Option<El>,
    /// Asked before the composer takes a key for itself: true is that the key was for something in the thread.
    pub first: Option<Rc<dyn Fn(&KeyEvent) -> bool>>,
    /// Scrolls the conversation with the keys the field has no use for: pages, and its ends.
    pub keys: Option<Rc<dyn Fn(Key)>>,
    /// Shows an agent at its place in the conversation.
    pub show_agent: Option<Rc<dyn Fn(&AgentEntry)>>,
    pub steps: Option<Steps>,
    pub agents: Option<RunAgents>,
    /// The context card is pinned beside the column, and lists the agents and the checklist there instead of here.
    pub docked: Option<Signal<bool>>,
    /// What the context card takes from the right of the column.
    pub aside: Option<Signal<f32>>,
    /// Given the way to quote a passage, while there is a composer to put it in.
    pub quote: Option<Signal<Option<Quote>>>,
    /// Told how high the composer is, for the thread to leave as much free under its last line.
    pub height: Option<Signal<f32>>,
    /// Draws the pet on the composer's top edge.
    pub pet: Option<Rc<dyn Fn(Edge) -> El>>,
}
