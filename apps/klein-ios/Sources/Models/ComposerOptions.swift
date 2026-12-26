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

    static let modes: [Mode] = [
        Mode(id: "accept-edits", label: "Auto", icon: "checkmark.shield"),
        Mode(id: "full-auto", label: "Full access", icon: "bolt"),
    ]

    static func defaultMode(_ saved: String?) -> String {
        saved == "full-auto" ? "full-auto" : "accept-edits"
    }

    static func allowedModes(_ allowed: [String]?) -> [Mode] {
        guard let allowed else { return modes }
        return modes.filter { allowed.contains($0.id) }
    }

    /// Preserve the least-to-most-permissive order on the wire. The last
    /// enabled option cannot be removed, and enabling all clears the policy.
    static func permissionPatch(for id: String, isOn: Bool, enabled: Set<String>) -> ServerSettingsPatch? {
        guard modes.contains(where: { $0.id == id }) else { return nil }
        var next = enabled
        if isOn { next.insert(id) } else { next.remove(id) }
        let ordered = modes.map(\.id).filter { next.contains($0) }
        guard !ordered.isEmpty else { return nil }
        return ServerSettingsPatch(permissionModes: ordered.count == modes.count ? .null : .value(ordered))
    }

    /// A restricted host may support only legacy modes. Keep that restriction
    /// without offering it as a new choice or promoting Auto to Full access.
    static func clampedMode(_ preferred: String, allowed: [String]?) -> String {
        let wanted = defaultMode(preferred)
        guard let allowed, !allowed.isEmpty else { return wanted }
        if allowed.contains(wanted) { return wanted }
        return ["accept-edits", "ask", "read-only", "full-auto"].first(where: allowed.contains) ?? "read-only"
    }

    static func modeCaveat(provider: String, mode: String) -> String? {
        provider == "cursor" && mode == "accept-edits" ? "Commands Cursor would ask about are refused" : nil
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
        modes.first { $0.id == id }?.label ?? (id == nil ? "Mode" : "Restricted")
    }

    static func modeIcon(_ id: String?) -> String {
        modes.first { $0.id == id }?.icon ?? "shield"
    }
}
