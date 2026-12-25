import Foundation

/// A link to one thread: `klein://chat/<session id>?server=<computer>`, as the
/// desktop app takes it (an MCP client can link its coding sessions this way).
///
/// `server` names a paired computer: its name, its address, or the address's
/// host name (any case). Without it, every paired computer is asked. Opening
/// the thread sends nothing to its agent.
struct ChatLink: Identifiable, Equatable {
    let id = UUID()
    let sessionId: String
    let server: String?

    init?(url: URL) {
        guard
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            components.scheme?.lowercased() == "klein"
        else { return nil }
        // klein://chat/<id> has the action as its host; klein:chat/<id> in its path.
        var parts = components.path.split(separator: "/").map(String.init)
        if let host = components.host, !host.isEmpty {
            parts.insert(host, at: 0)
        }
        guard parts.first?.lowercased() == "chat" else { return nil }
        let items = components.queryItems ?? []
        let value = { (name: String) -> String? in
            guard let raw = items.first(where: { $0.name == name })?.value?.trimmingCharacters(in: .whitespaces), !raw.isEmpty
            else { return nil }
            return raw
        }
        guard
            let sessionId = parts.count > 1 ? parts[1] : value("id"),
            sessionId.range(of: #"^[\w.:-]{1,200}$"#, options: .regularExpression) != nil
        else { return nil }
        self.sessionId = sessionId
        server = value("server")
    }

    static func == (lhs: ChatLink, rhs: ChatLink) -> Bool { lhs.id == rhs.id }

    init(sessionId: String, server: String?) {
        self.sessionId = sessionId
        self.server = server
    }

    /// Whether `server` means this paired computer. A link without one means any.
    func names(_ paired: PairedServer) -> Bool { paired.isNamed(server) }
}

/// A link to a computer's screen:
/// `klein://screen?server=<name>&computer=<id>&handoff=<id>`. `server` is the
/// paired computer to ask, `computer` one it can open (itself when left out).
struct ScreenURL: Identifiable, Equatable {
    let id = UUID()
    let server: String?
    let computer: String
    let handoff: String?

    init?(url: URL) {
        guard
            let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
            components.scheme?.lowercased() == "klein",
            (components.host ?? components.path.split(separator: "/").first.map(String.init))?.lowercased() == "screen"
        else { return nil }
        let value = { (name: String) -> String? in
            let raw = components.queryItems?.first { $0.name == name }?.value?.trimmingCharacters(in: .whitespaces)
            return raw?.isEmpty == false ? raw : nil
        }
        server = value("server")
        computer = value("computer") ?? RemoteWire.selfComputer
        handoff = value("handoff")
    }

    static func == (lhs: ScreenURL, rhs: ScreenURL) -> Bool { lhs.id == rhs.id }
}

extension PairedServer {
    /// Whether a link's `server` means this computer: its id, name, address or host.
    func isNamed(_ server: String?) -> Bool {
        guard let server else { return true }
        let paired = self
        let wanted = server.lowercased()
        let trimmed = { (url: String) in url.trimmingCharacters(in: CharacterSet(charactersIn: "/")).lowercased() }
        return paired.id.uuidString.lowercased() == wanted
            || paired.name.lowercased() == wanted
            || trimmed(paired.url) == trimmed(server)
            || URLComponents(string: paired.url)?.host?.lowercased() == wanted
    }
}
