import Foundation

/// A computer whose screen can be opened from here, however it is reached.
struct ScreenEntry: Identifiable {
    let connection: ServerConnection
    let computer: String
    let name: String
    /// Which computer it really is, where that is known.
    var host: String?
    var platform: String?
    var available = false
    var locked = false
    /// Why not, and what to do about it.
    var reason: String?

    var id: String { "\(connection.server.id.uuidString)/\(computer)" }
    var isDirect: Bool { computer == RemoteWire.selfComputer }

    @MainActor var target: ScreenTarget {
        ScreenTarget(
            connection: connection, computer: computer,
            place: ScreenPlace(id: computer, listed: name, server: connection.server.name), platform: platform
        )
    }
}

/// An agent's request, with the connection it came over.
struct ScreenRequest: Identifiable {
    let handoff: RemoteHandoff
    let connection: ServerConnection
    var id: String { handoff.id }

    @MainActor private var listed: RemoteComputer? { connection.remoteComputers.first { $0.id == handoff.computer } }

    @MainActor var place: ScreenPlace {
        ScreenPlace(
            id: handoff.computer, listed: listed?.name ?? handoff.computerName, server: connection.server.name,
            isAgents: handoff.target == "agent"
        )
    }

    @MainActor var target: ScreenTarget {
        ScreenTarget(connection: connection, computer: handoff.computer, place: place, platform: listed?.platform, handoff: handoff)
    }
}

@MainActor
enum ScreenDirectory {
    /// Every computer once: straight to it where that works, through another
    /// paired one where only that does.
    static func entries(_ connections: [ServerConnection]) -> [ScreenEntry] {
        var direct: [ScreenEntry] = []
        var relayed: [ScreenEntry] = []
        for connection in connections {
            let name = connection.server.name
            var own = ScreenEntry(
                connection: connection, computer: RemoteWire.selfComputer, name: name, host: connection.server.fingerprint
            )
            if connection.status != .connected {
                own.reason = connection.status.needsUser
                    ? "This connection needs your attention on the home screen."
                    : "Can’t reach it. Check that Klein is open there and Tailscale is connected."
            } else if !connection.supports(.remoteControl) {
                own.reason = "Update Klein on \(name) to open its screen from here."
            } else if !connection.server.isEncrypted {
                own.reason = "This connection isn’t encrypted. Scan a fresh pairing code first."
            } else if let known = connection.remoteComputers.first(where: { $0.id == RemoteWire.selfComputer }) {
                own.fill(from: known)
            } else {
                own.reason = connection.remoteFailure ?? "Checking…"
            }
            direct.append(own)
            guard connection.status == .connected, connection.server.isEncrypted else { continue }
            for computer in connection.remoteComputers where computer.id != RemoteWire.selfComputer {
                var entry = ScreenEntry(connection: connection, computer: computer.id, name: computer.name, host: computer.host)
                entry.fill(from: computer)
                relayed.append(entry)
            }
        }
        var entries = direct
        // The long way round only where the short one doesn't work, and always
        // under its own line: which computer it leads to is only what the one
        // in the middle says, so it never takes another one's place.
        for entry in relayed where !entries.contains(where: { same($0, entry) && ($0.available || !entry.available) }) {
            entries.append(entry)
        }
        return entries
    }

    static func requests(_ connections: [ServerConnection]) -> [ScreenRequest] {
        var seen: Set<String> = []
        return connections.flatMap { connection in
            connection.handoffs.filter { seen.insert($0.id).inserted }.map { ScreenRequest(handoff: $0, connection: connection) }
        }
        .sorted { $0.handoff.createdAt < $1.handoff.createdAt }
    }

    /// By certificate where both have one. Else "Mac mini", "mac-mini" and "Mac-mini.local" are one computer.
    private static func same(_ left: ScreenEntry, _ right: ScreenEntry) -> Bool {
        if let one = left.host, let other = right.host { return one == other }
        return RemoteComputer.key(left.name) == RemoteComputer.key(right.name)
    }
}

private extension ScreenEntry {
    mutating func fill(from computer: RemoteComputer) {
        platform = computer.platform
        available = computer.available
        locked = computer.locked ?? false
        if !computer.available { reason = computer.message ?? computer.plainReason }
    }
}
