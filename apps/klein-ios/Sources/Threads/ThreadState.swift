import Foundation

/// What a thread is doing, as the list tells it.
enum ThreadState: Equatable {
    case needsYou(count: Int, isQuestion: Bool)
    /// Its agent waits for someone at a computer's screen.
    case handedOff
    case working
    case idle
    case ended

    var waitsOnReader: Bool {
        switch self {
        case .needsYou, .handedOff: return true
        default: return false
        }
    }
}

/// Which project a thread belongs to. Threads outside any go under "General".
struct ProjectIdentity: Hashable {
    let key: String
    let name: String
    let path: String?

    static func key(projectId: String?, cwd: String?) -> String {
        if let projectId, !projectId.isEmpty { return "id:\(projectId)" }
        if let cwd, !cwd.isEmpty {
            return "cwd:\(cwd.hasSuffix("/") && cwd.count > 1 ? String(cwd.dropLast()) : cwd)"
        }
        return "__general__"
    }
}

@MainActor
extension ServerConnection {
    /// What the list shows is from before: the computer can't say what is true now.
    var isStale: Bool { status == .offline || status.needsUser }

    func state(of info: SessionInfo) -> ThreadState {
        if !info.live && info.resumable != true { return .ended }
        if isStale { return .idle }
        let held = controller(for: info.sessionId)
        let approvals = held?.pendingPermissions.count ?? info.pendingPermissions ?? 0
        if approvals > 0 {
            return .needsYou(count: approvals, isQuestion: held?.pendingPermissions.first?.isQuestion == true)
        }
        // Busy, but with nothing until the person has been there.
        if handoffs.contains(where: { $0.sessionId == info.sessionId }) { return .handedOff }
        return (held?.busy ?? info.busy ?? false) ? .working : .idle
    }

    func projectKey(of info: SessionInfo) -> String {
        ProjectIdentity.key(projectId: info.projectId, cwd: info.cwd)
    }

    func projectLabel(of info: SessionInfo) -> String? {
        if let name = info.projectName, !name.isEmpty { return name }
        guard let cwd = info.cwd, !cwd.isEmpty else { return nil }
        return projectName(for: cwd) ?? (cwd as NSString).lastPathComponent
    }

    /// Whether a search finds it: by title, project, folder, model or agent.
    func matches(_ info: SessionInfo, _ needle: String) -> Bool {
        var texts = [info.displayTitle, projectLabel(of: info), info.cwd, info.model, ProviderStyle.name(info.provider)]
        texts.append(info.model.map(ModelList.formatModelName))
        return texts.contains { $0?.localizedStandardContains(needle) == true }
    }

    /// The computer's own projects as its sidebar has them, then the folders
    /// it doesn't list that threads run in, by name.
    var identities: [ProjectIdentity] {
        // An older computer names a project on its threads but not in its
        // project list: there, a thread's folder says which project that is.
        var keyByPath: [String: String] = [:]
        for info in sessions {
            if let id = info.projectId, !id.isEmpty, let cwd = info.cwd, keyByPath[cwd] == nil {
                keyByPath[cwd] = ProjectIdentity.key(projectId: id, cwd: cwd)
            }
        }
        var found: [ProjectIdentity] = []
        var seen: Set<String> = []
        for project in projects {
            let key = project.projectId.map { ProjectIdentity.key(projectId: $0, cwd: project.path) }
                ?? keyByPath[project.path] ?? ProjectIdentity.key(projectId: nil, cwd: project.path)
            guard seen.insert(key).inserted else { continue }
            found.append(ProjectIdentity(key: key, name: project.name, path: project.path))
        }
        var others: [ProjectIdentity] = []
        for info in sessions {
            let key = projectKey(of: info)
            guard seen.insert(key).inserted else { continue }
            others.append(ProjectIdentity(key: key, name: projectLabel(of: info) ?? "General", path: info.cwd))
        }
        others.sort { left, right in
            let order = left.name.localizedStandardCompare(right.name)
            return order == .orderedSame ? left.key < right.key : order == .orderedAscending
        }
        return found + others
    }
}

// MARK: - the list's order

/// A project as the list's filter knows it. The same name on two computers is
/// one project; two of one name on a computer stay two.
@MainActor
struct ProjectChoice: Identifiable {
    struct Place {
        let connection: ServerConnection
        let identity: ProjectIdentity
    }

    let id: String
    let name: String
    private(set) var places: [Place]

    /// Where a new thread of it starts: there, if the project is on that
    /// computer, or else on one that answers.
    func start(preferring home: ServerConnection) -> Place? {
        let ready = places.filter { $0.connection.status == .connected }
        return ready.first { $0.connection === home } ?? ready.first
    }

    func holds(_ info: SessionInfo, on connection: ServerConnection) -> Bool {
        let key = connection.projectKey(of: info)
        return places.contains { $0.connection === connection && $0.identity.key == key }
    }

    static func gather(_ connections: [ServerConnection]) -> [ProjectChoice] {
        var found: [ProjectChoice] = []
        var at: [String: Int] = [:]
        for connection in connections {
            var named: [String: Int] = [:]
            for identity in connection.identities {
                let name = identity.name.lowercased()
                named[name, default: 0] += 1
                let id = "\(name)#\(named[name] ?? 1)"
                let place = Place(connection: connection, identity: identity)
                if let index = at[id] {
                    found[index].places.append(place)
                } else {
                    at[id] = found.count
                    found.append(ProjectChoice(id: id, name: identity.name, places: [place]))
                }
            }
        }
        return found
    }
}

/// The threads of one computer or of all of them, as an inbox: what waits for
/// the reader, then the reader's own threads, and out of the way what still
/// runs, which comes back to the top when it finishes. The desktop's list goes
/// by the same rules (`ui/list/inbox.ts`).
@MainActor
struct Inbox {
    struct Entry: Identifiable {
        let info: SessionInfo
        let state: ThreadState
        let connection: ServerConnection
        /// Two computers may know the same thread.
        var id: String { "\(connection.server.id)-\(info.sessionId)" }
    }

    /// A thread and the ones its agent started.
    struct Family: Identifiable {
        let top: Entry
        var others: [Entry] = []
        /// A family moves as one, by its most recently active thread.
        var activity: Double
        var id: String { top.id }
        var working: Int { others.filter { $0.state == .working }.count }
        var isWorking: Bool { top.state == .working || (working > 0 && !top.state.waitsOnReader) }
        /// Alone and waiting: shown under Needs You, so not again below. A
        /// handoff's line up there leads to the screen, so its thread stays.
        var isOnTop: Bool {
            if case .needsYou = top.state { return others.isEmpty }
            return false
        }
    }

    private(set) var waiting: [Entry] = []
    /// Pinned ones first, then the most recently active.
    private(set) var threads: [Family] = []
    private(set) var working: [Family] = []
    private(set) var ended: [Entry] = []
    private(set) var archived: [Entry] = []

    init(_ connections: [ServerConnection], project: ProjectChoice? = nil) {
        for connection in connections {
            var open: [Entry] = []
            for info in connection.sessions {
                if let project, !project.holds(info, on: connection) { continue }
                let entry = Entry(info: info, state: connection.state(of: info), connection: connection)
                if info.isArchived {
                    archived.append(entry)
                } else if entry.state == .ended && !info.isPinned {
                    ended.append(entry)
                } else {
                    if entry.state.waitsOnReader { waiting.append(entry) }
                    open.append(entry)
                }
            }
            for family in Self.families(open, on: connection) where !family.isOnTop {
                if family.isWorking { working.append(family) } else { threads.append(family) }
            }
        }
        // Who has waited longest is first: that agent is standing still.
        waiting.sort { Self.newerFirst($1, $0) }
        threads.sort { left, right in
            if left.top.info.isPinned != right.top.info.isPinned { return left.top.info.isPinned }
            return Self.newerFirst(left, right)
        }
        working.sort(by: Self.newerFirst)
        ended.sort(by: Self.newerFirst)
        archived.sort(by: Self.newerFirst)
    }

    /// What waits for an answer on computers the list doesn't show. A handoff
    /// has a line of its own, whichever computer it is on.
    static func waiting(on connections: [ServerConnection]) -> [Entry] {
        connections.flatMap { connection in
            connection.sessions
                .filter { !$0.isArchived }
                .map { Entry(info: $0, state: connection.state(of: $0), connection: connection) }
                .filter { if case .needsYou = $0.state { true } else { false } }
        }
        .sorted { newerFirst($1, $0) }
    }

    static func matches(_ needle: String, on connections: [ServerConnection], project: ProjectChoice? = nil) -> [Entry] {
        connections.flatMap { connection in
            connection.sessions
                .filter { project?.holds($0, on: connection) != false && connection.matches($0, needle) }
                .map { Entry(info: $0, state: connection.state(of: $0), connection: connection) }
        }
        .sorted(by: newerFirst)
    }

    /// Most recently active first, and one fixed order between threads that tie.
    private static func newerFirst(_ left: Entry, _ right: Entry) -> Bool {
        if left.info.activityAt != right.info.activityAt { return left.info.activityAt > right.info.activityAt }
        if left.info.createdAt != right.info.createdAt { return left.info.createdAt > right.info.createdAt }
        return left.id < right.id
    }

    private static func newerFirst(_ left: Family, _ right: Family) -> Bool {
        left.activity == right.activity ? newerFirst(left.top, right.top) : left.activity > right.activity
    }

    private static func families(_ open: [Entry], on connection: ServerConnection) -> [Family] {
        let starters = starters(among: open, on: connection)
        var families: [String: Family] = [:]
        for entry in open where starters[entry.info.sessionId] == nil {
            families[entry.info.sessionId] = Family(top: entry, activity: entry.info.activityAt)
        }
        for entry in open {
            guard let starter = starters[entry.info.sessionId], var family = families[starter] else { continue }
            family.others.append(entry)
            family.activity = max(family.activity, entry.info.activityAt)
            families[starter] = family
        }
        return families.values.map { family in
            var family = family
            family.others.sort { $0.info.createdAt < $1.info.createdAt }
            return family
        }
    }

    /// Each thread an agent started, to the thread at the top of its family.
    /// Both must be in the same project and still open.
    private static func starters(among open: [Entry], on connection: ServerConnection) -> [String: String] {
        guard open.contains(where: { $0.info.startedBy != nil }) else { return [:] }
        let byId = Dictionary(open.map { ($0.info.sessionId, $0.info) }, uniquingKeysWith: { first, _ in first })
        var tops: [String: String] = [:]
        for entry in open {
            var top: String?
            var at = entry.info
            // A loop ends the climb.
            var climbed: Set<String> = [entry.info.sessionId]
            while let id = at.startedBy, let starter = byId[id],
                  connection.projectKey(of: starter) == connection.projectKey(of: entry.info), climbed.insert(id).inserted {
                top = starter.sessionId
                at = starter
            }
            tops[entry.info.sessionId] = top
        }
        return tops
    }
}
