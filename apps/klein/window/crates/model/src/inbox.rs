//! `ui/list/inbox.ts`: the list as an inbox: what waits for the user, what came back from the agents, the user's own
//! chats, and last what still runs. Order only; `shelves` says where each chat belongs.

use std::collections::{HashMap, HashSet};
use std::sync::Arc;

use crate::attention::{Attention, attention_of};
use crate::sidebar_shelves::Shelf;
use crate::state::Tabs;
use crate::tab::Tab;

/// The groups, top to bottom. Earlier is the rest of Chats, behind its own row.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Section {
    Needs,
    Done,
    Chats,
    Earlier,
    Working,
}

pub const SECTIONS: [Section; 5] = [
    Section::Needs,
    Section::Done,
    Section::Chats,
    Section::Earlier,
    Section::Working,
];

#[derive(Debug, Clone, Default, PartialEq)]
pub struct Sections {
    pub needs: Tabs,
    pub done: Tabs,
    pub chats: Tabs,
    pub earlier: Tabs,
    pub working: Tabs,
}

impl Sections {
    pub fn of(&self, section: Section) -> &Tabs {
        match section {
            Section::Needs => &self.needs,
            Section::Done => &self.done,
            Section::Chats => &self.chats,
            Section::Earlier => &self.earlier,
            Section::Working => &self.working,
        }
    }

    pub fn of_mut(&mut self, section: Section) -> &mut Tabs {
        match section {
            Section::Needs => &mut self.needs,
            Section::Done => &mut self.done,
            Section::Chats => &mut self.chats,
            Section::Earlier => &mut self.earlier,
            Section::Working => &mut self.working,
        }
    }
}

/// The shelves as the inbox groups them. Chats and Earlier are made of `pinned` and `read`.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct InboxSections {
    pub needs: Tabs,
    pub done: Tabs,
    pub working: Tabs,
    pub pinned: Tabs,
    pub read: Tabs,
}

fn waits(tab: &Arc<Tab>) -> bool {
    attention_of(tab).is_some_and(Attention::is_waiting)
}

/// `reading` is the reply on screen: it is no longer unread, and stays under Done.
pub fn inbox_sections(
    shelf: impl Fn(Shelf) -> Tabs,
    at: impl Fn(&Tab) -> f64,
    family: impl Fn(&Arc<Tab>) -> Tabs,
    reading: Option<&str>,
) -> InboxSections {
    let newest = |mut tabs: Tabs| {
        tabs.sort_by(|a, b| at(b).total_cmp(&at(a)));
        tabs
    };
    let (mut asking, rest): (Tabs, Tabs) = shelf(Shelf::NeedsYou)
        .into_iter()
        .partition(|tab| family(tab).iter().any(waits));
    let mut out = InboxSections {
        done: shelf(Shelf::ReadyToReview),
        ..InboxSections::default()
    };
    for tab in shelf(Shelf::Pinned)
        .into_iter()
        .chain(shelf(Shelf::Working))
    {
        // A pin or a child still running must not bury the parent's own reply.
        if !tab.running && (tab.unread || Some(tab.id.as_str()) == reading) {
            out.done.push(tab);
        // Pinned or not, a chat that runs has nothing to show yet.
        } else if tab.is_pinned() && !family(&tab).iter().any(|item| item.running) {
            out.pinned.push(tab);
        } else {
            out.working.push(tab);
        }
    }
    // Who has waited longest is first: that agent is standing still.
    asking.sort_by(|a, b| at(a).total_cmp(&at(b)));
    asking.extend(newest(rest));
    out.needs = asking;
    out.done = newest(out.done);
    out.read = newest(shelf(Shelf::Active));
    out
}

/// Rows keep their group and place while the list is in use. What finishes meanwhile joins the end of its group, except
/// while the pointer is moving: then it waits, so that no row slips from under it.
pub fn hold_sections(rows: &Sections, previous: &Sections, moving: bool) -> Sections {
    let mut live: HashMap<&str, (&Arc<Tab>, Section)> = HashMap::new();
    for section in SECTIONS {
        live.extend(
            rows.of(section)
                .iter()
                .map(|tab| (tab.id.as_str(), (tab, section))),
        );
    }
    let mut held = Sections::default();
    let mut kept = HashSet::new();
    for section in SECTIONS {
        for before in previous.of(section) {
            let Some(&(tab, now)) = live.get(before.id.as_str()) else {
                continue;
            };
            if (section == Section::Working && now != section && !moving)
                || !kept.insert(tab.id.as_str())
            {
                continue;
            }
            held.of_mut(section).push(Arc::clone(tab));
        }
    }
    for section in SECTIONS {
        for tab in rows.of(section) {
            if live[tab.id.as_str()].1 == section && kept.insert(tab.id.as_str()) {
                held.of_mut(section).push(Arc::clone(tab));
            }
        }
    }
    held
}

/// Where to go from the chat on screen: down Needs you and around, then the same in Done. A row whose own subthread
/// waits stands for that subthread. Rows kept in place though they were read, and results that went to another chat,
/// are nothing to go to.
pub fn next_up(
    sections: &Sections,
    family: impl Fn(&Arc<Tab>) -> Tabs,
    active: Option<&str>,
) -> Option<Arc<Tab>> {
    let is_active = |tab: &Arc<Tab>| Some(tab.id.as_str()) == active;
    let after = |rows: &Tabs| {
        let next = rows
            .iter()
            .position(|tab| family(tab).iter().any(is_active))
            .map_or(0, |at| at + 1);
        let mut rows = rows.clone();
        rows.rotate_left(next);
        rows
    };
    for row in after(&sections.needs) {
        let others: Tabs = family(&row)
            .into_iter()
            .filter(|tab| !is_active(tab))
            .collect();
        let failed = |tab: &&Arc<Tab>| attention_of(tab) == Some(Attention::Failed);
        if let Some(target) = others
            .iter()
            .find(|tab| waits(tab))
            .or_else(|| others.iter().find(failed))
        {
            return Some(Arc::clone(target));
        }
    }
    after(&sections.done)
        .into_iter()
        .find(|tab| !is_active(tab) && attention_of(tab).is_some())
}
