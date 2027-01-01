//! `machine-status.ts` and `shared/machines.ts`: how a paired computer is doing, in words.

use klein_wire::{
    ConnectionInfoKind, ConnectionStatus, MachinePressure, MachineView, PairedAccess,
};

use crate::js;

/// Klein once placed work by load under these names. An agent that still uses them names no computer.
pub fn picked_machine(name: Option<&str>) -> Option<&str> {
    name.filter(|name| !matches!(*name, "" | "auto" | "prefer-remote"))
}

/// What devices paired with this computer may do here.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AccessLevel {
    Chat,
    Work,
    Screen,
}

impl AccessLevel {
    pub const ALL: [Self; 3] = [Self::Chat, Self::Work, Self::Screen];

    pub fn access(self) -> PairedAccess {
        let (work, screen) = (self != Self::Chat, self == Self::Screen);
        PairedAccess {
            work,
            screen,
            agents: screen,
        }
    }

    /// `None` for a mix from before there was one choice, which stays as it was.
    pub fn of(access: &PairedAccess) -> Option<Self> {
        Self::ALL
            .into_iter()
            .find(|level| level.access() == *access)
    }
}

/// Settings, Machines, with a computer's screen open when an agent handed a step over there.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MachineNote {
    /// A command a chat ran on another computer.
    Job(String),
    Machines,
}

/// What a notification about the machines opens, by its key.
pub fn machine_note(key: &str) -> MachineNote {
    key.strip_prefix("machines:job:")
        .map_or(MachineNote::Machines, |job| {
            MachineNote::Job(job.to_owned())
        })
}

/// Whether chats can get worktrees there, as last heard.
pub fn allows_work(machines: &[MachineView], connection_id: &str) -> bool {
    let machine = machines
        .iter()
        .find(|machine| machine.connection.id == connection_id);
    machine
        .and_then(|machine| machine.health.as_ref())
        .is_some_and(|health| health.compute)
}

pub fn machine_label(machine: &MachineView) -> &str {
    if machine.connection.kind == ConnectionInfoKind::Local {
        "This computer"
    } else {
        &machine.connection.label
    }
}

fn has_error(machine: &MachineView) -> Option<&str> {
    machine.error.as_deref().filter(|error| !error.is_empty())
}

/// Whether a computer is there and has room, in a word or two.
pub fn machine_state(machine: &MachineView) -> &str {
    match machine.connection.status {
        ConnectionStatus::Connected => {}
        ConnectionStatus::Connecting => return "Connecting\u{2026}",
        _ => return "Offline",
    }
    if has_error(machine).is_some() {
        return "Unavailable";
    }
    let Some(health) = &machine.health else {
        return "Checking\u{2026}";
    };
    if let Some(blocked) = health
        .blocked
        .as_deref()
        .filter(|blocked| !blocked.is_empty())
    {
        return blocked;
    }
    match health.pressure {
        MachinePressure::Overloaded => "Under load",
        MachinePressure::Busy => "Busy",
        _ => "Ready",
    }
}

/// How a computer is doing, in one plain line.
pub fn machine_line(machine: &MachineView) -> String {
    let state = machine_state(machine);
    if machine.connection.status == ConnectionStatus::Connecting {
        return state.to_owned();
    }
    if machine.connection.status != ConnectionStatus::Connected {
        return machine
            .connection
            .error
            .clone()
            .unwrap_or_else(|| state.to_owned());
    }
    if let Some(error) = has_error(machine) {
        return error.to_owned();
    }
    let Some(health) = &machine.health else {
        return state.to_owned();
    };
    let held = js::truthy(&health.blocked) || health.pressure == MachinePressure::Available;
    let why = health
        .reasons
        .first()
        .filter(|why| !held && !why.is_empty());
    let mut line = why.map_or_else(|| state.to_owned(), |why| format!("{state} ({why})"));
    if health.agents == 1.0 {
        line.push_str(", 1 agent working");
    } else if health.agents > 0.0 {
        line.push_str(&format!(", {} agents working", js::number(health.agents)));
    }
    if machine.connection.kind == ConnectionInfoKind::Remote && !health.compute {
        line.push_str(", allows chats only");
    }
    line
}

/// How long a command has run.
pub fn elapsed(ms: f64) -> String {
    if ms < 60_000.0 {
        return format!("{}s", js::number(js::round(ms / 1_000.0).max(0.0)));
    }
    format!(
        "{}m {}s",
        js::number((ms / 60_000.0).floor()),
        js::number(js::round(ms % 60_000.0 / 1_000.0))
    )
}

pub fn bytes(size: f64) -> String {
    const KB: f64 = 1_024.0;
    if size < KB {
        format!("{} B", js::number(size))
    } else if size < KB * KB {
        format!("{} KB", js::number((size / KB).ceil()))
    } else {
        format!("{} MB", js::fixed(size / (KB * KB), 1))
    }
}
