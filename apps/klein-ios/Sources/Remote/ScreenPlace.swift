import Foundation

/// What a screen is called on this phone. A computer's name is the one it was
/// paired under: what it says about itself, or about others, decides nothing
/// here, or one paired computer could ask for another one's password.
struct ScreenPlace: Equatable {
    let computer: String
    /// The paired computer the picture and the typing pass through.
    let via: String?
    /// The desktop an agent has to itself there, not the real screen.
    let isAgents: Bool

    /// `id` as in `RemoteComputer.id`, `listed` the name `server` gives it.
    init(id: String, listed: String?, server: String, isAgents: Bool = false) {
        let direct = id == RemoteWire.selfComputer
        computer = direct ? server : listed ?? "another computer"
        via = direct ? nil : server
        self.isAgents = isAgents
    }

    /// Inside a sentence.
    var name: String {
        (isAgents ? "the agent’s desktop on \(computer)" : computer) + (via.map { " through \($0)" } ?? "")
    }

    /// The same at the start of one.
    var opening: String { isAgents ? "The" + name.dropFirst(3) : name }

    /// On its own, with `detail` under it.
    var heading: String { isAgents ? "The agent’s desktop" : computer }

    /// The rest of the name, and what else has to be said about it.
    func detail(_ more: String? = nil) -> String? {
        let parts = [isAgents ? "on \(computer)" : nil, via.map { "through \($0)" }, more].compactMap { $0 }
        guard let first = parts.first?.first else { return nil }
        return first.uppercased() + parts.joined(separator: ", ").dropFirst()
    }

    /// Who else gets a password typed there.
    var caution: String? {
        var words: [String] = []
        if isAgents { words.append("The agent can use this desktop again afterwards, so \(computer)’s own password doesn’t belong here.") }
        if let via { words.append("It passes through \(via), which could read it.") }
        return words.isEmpty ? nil : words.joined(separator: " ")
    }
}

/// How long one look at the owner's face counts: for as long as the screen is
/// in front, and a moment after, for a trip to a password app.
struct GatePass {
    static let grace = Duration.seconds(60)
    /// Runs on while the phone sleeps, and nobody can set it back.
    private var seen: ContinuousClock.Instant?

    /// They passed, or a screen they had open went away just now.
    mutating func renew(_ now: ContinuousClock.Instant = .now) { seen = now }

    func holds(_ now: ContinuousClock.Instant = .now) -> Bool { seen.map { now - $0 < Self.grace } ?? false }
}
