//! `find-reveal.ts`: what a disclosure in the thread answers to when a match inside it should be shown, and the match
//! that is on its way to the screen.

pub fn turn(user_id: &str) -> String {
    format!("turn:{user_id}")
}

pub fn group(group_id: &str) -> String {
    format!("group:{group_id}")
}

pub fn tool(tool_id: &str) -> String {
    format!("tool:{tool_id}")
}

pub fn thought(id: &str) -> String {
    format!("thought:{id}")
}

pub fn agent(id: &str) -> String {
    format!("agent:{id}")
}

/// A turn's file summary.
pub fn changes(id: &str) -> String {
    format!("changes:{id}")
}

/// One file's diff in that card.
pub fn change_file(id: &str, path: &str) -> String {
    format!("changes:{id}:{path}")
}

/// A diff drawn a stretch at a time; find draws on to a match past the stretch.
pub fn diff(segment_id: &str) -> String {
    format!("diff:{segment_id}")
}

/// Text folded to its first lines; find opens it only when the match is in the folded part.
pub fn fold(id: &str) -> String {
    format!("fold:{id}")
}

/// An error's own words, behind the line that says what went wrong.
pub fn details(id: &str) -> String {
    format!("details:{id}")
}

/// A match find wants on screen: the disclosures around it, and where it is.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct RevealRequest {
    /// Reveal ids of every disclosure the match sits behind, outermost first.
    pub chain: Vec<String>,
    /// The segment the match is in.
    pub segment: String,
    /// The match's offset in that segment's text, in bytes.
    pub start: usize,
    pub length: usize,
}

/// The match on its way to the screen. A disclosure asks when a request is made and when it first appears (inside one
/// that just opened), and opens if it is named; nothing that appears after the match is on screen does.
#[derive(Debug, Clone, Default)]
pub struct Reveal {
    pending: Option<RevealRequest>,
}

impl Reveal {
    pub fn reveal(&mut self, request: RevealRequest) {
        self.pending = Some(request);
    }

    /// The match is on screen: nothing that appears later should open for it.
    pub fn settle(&mut self) {
        self.pending = None;
    }

    /// The request, for the list that scrolls to its turn.
    pub fn pending(&self) -> Option<&RevealRequest> {
        self.pending.as_ref()
    }

    /// The request, when the match sits behind this disclosure.
    pub fn for_id(&self, id: &str) -> Option<&RevealRequest> {
        self.pending
            .as_ref()
            .filter(|request| request.chain.iter().any(|entry| entry == id))
    }
}
