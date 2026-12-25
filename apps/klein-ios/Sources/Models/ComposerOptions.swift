import Foundation

/// How a provider id reads in the UI — the desktop app's labels.
enum ProviderStyle {
    static func name(_ id: String) -> String {
        switch id {
        case "claude": return "Claude Code"
        case "codex": return "Codex"
        case "opencode": return "OpenCode"
        case "cursor": return "Cursor"
        case "pi": return "Pi"
        case "antigravity": return "Antigravity"
        default: return id.prefix(1).uppercased() + id.dropFirst()
        }
    }

    static func monogram(_ id: String) -> String {
        name(id).prefix(1).uppercased()
    }

    /// Whether the agent takes a reasoning effort before a session says so
    /// (its snapshot's capabilities): Cursor's print mode has no such flag.
    static func takesEffort(_ id: String) -> Bool {
        id != "cursor"
    }
}

/// Composer option sets shared by the new-task sheet and the chat composer.
enum ComposerOptions {
    struct Mode: Identifiable, Equatable {
        let id: String
        let label: String
        let icon: String
    }

    /// Least to most permissive, matching the desktop app's `MODE_LABELS`.
    static let modes: [Mode] = [
        Mode(id: "read-only", label: "Just looking", icon: "eye"),
        Mode(id: "ask", label: "Ask me first", icon: "hand.raised"),
        Mode(id: "accept-edits", label: "Edit freely", icon: "square.and.pencil"),
        Mode(id: "full-auto", label: "Full access", icon: "bolt"),
    ]

    /// The modes the server allows; all four when unrestricted.
    static func allowedModes(_ allowed: [String]?) -> [Mode] {
        guard let allowed, !allowed.isEmpty else { return modes }
        let set = Set(allowed)
        let filtered = modes.filter { set.contains($0.id) }
        return filtered.isEmpty ? modes : filtered
    }

    /// Preserve the least-to-most-permissive order on the wire. The last
    /// enabled option cannot be removed, and enabling all clears the policy.
    static func permissionPatch(for id: String, isOn: Bool, enabled: Set<String>) -> ServerSettingsPatch? {
        var next = enabled
        if isOn { next.insert(id) } else { next.remove(id) }
        let ordered = modes.map(\.id).filter { next.contains($0) }
        guard !ordered.isEmpty else { return nil }
        return ServerSettingsPatch(permissionModes: ordered.count == modes.count ? .null : .value(ordered))
    }

    /// Picks `preferred` when allowed, else the nearest less-permissive allowed
    /// mode (matching the desktop app's `allowedMode`), else the safest allowed.
    static func clampedMode(_ preferred: String, allowed: [String]?) -> String {
        let permitted = allowedModes(allowed)
        if permitted.contains(where: { $0.id == preferred }) { return preferred }
        let order = modes.map(\.id)
        if let wantedIndex = order.firstIndex(of: preferred) {
            for index in stride(from: wantedIndex - 1, through: 0, by: -1) {
                if permitted.contains(where: { $0.id == order[index] }) { return order[index] }
            }
        }
        return permitted.first?.id ?? "ask"
    }

    /// What a mode really does when an agent can't do it as named (desktop `MODE_CAVEATS`).
    static func modeCaveat(provider: String, mode: String) -> String? {
        guard provider == "cursor" else { return nil }
        switch mode {
        case "read-only": return "Cursor is told not to change anything, but can’t be held to it"
        case "ask": return "Cursor can’t ask first, so it only proposes changes"
        case "accept-edits": return "Commands Cursor would ask about are refused"
        default: return nil
        }
    }

    /// The desktop's levels for a model that doesn't list its own.
    static let defaultEfforts = ["low", "medium", "high"]

    /// The effort levels `model` takes: its own list, else the default three.
    static func efforts(for model: ModelInfo?, in list: ModelList? = nil) -> [String] {
        if let list { return list.effortLevels(for: model) }
        if let listed = model?.reasoningEfforts, !listed.isEmpty { return listed }
        return defaultEfforts
    }

    /// Until the session says which mode it runs in, the pill claims none.
    static func modeLabel(_ id: String?) -> String {
        modes.first { $0.id == id }?.label ?? "Mode"
    }

    static func modeIcon(_ id: String?) -> String {
        modes.first { $0.id == id }?.icon ?? "questionmark.circle"
    }
}
