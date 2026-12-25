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

    /// Not every thread is the same agent's.
    var runsSeveralAgents: Bool {
        guard let first = sessions.first?.provider else { return false }
        return sessions.contains { $0.provider != first }
    }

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

    /// "2 need you, 3 working", or how the connection stands.
    var summary: String {
        guard status == .connected, loaded else { return status == .connected ? "Loading…" : status.label }
        var waiting = 0, working = 0
        // Threads this list doesn't show count as well.
        var handedOff = Set(handoffs.compactMap(\.sessionId))
        for info in sessions where !info.isArchived {
            handedOff.remove(info.sessionId)
            let state = state(of: info)
            if state.waitsOnReader { waiting += 1 } else if state == .working { working += 1 }
        }
        waiting += handedOff.count
        let parts = [waiting == 0 ? nil : waiting == 1 ? "1 needs you" : "\(waiting) need you", working == 0 ? nil : "\(working) working"]
        let said = parts.compactMap(\.self).joined(separator: ", ")
        return said.isEmpty ? "Nothing running" : said
    }
}

// MARK: - the list's order

/// A computer's threads as the list shows them. Projects keep the computer's
/// own order whatever their threads do, so nothing jumps; inside one, pinned
/// threads come first, then the most recently active.
@MainActor
struct ThreadArrangement {
    struct Entry: Identifiable {
        let info: SessionInfo
        let state: ThreadState
        var id: String { info.sessionId }
    }

    /// A thread and the ones its agent started.
    struct Family: Identifiable {
        let top: Entry
        var others: [Entry] = []
        /// A family moves as one, by its most recently active thread.
        var activity: Double
        var id: String { top.id }
        var working: Int { others.filter { $0.state == .working }.count }
        /// Alone and waiting: shown above the projects, so not again in one. A
        /// handoff's line up there leads to the screen, so its thread stays.
        var isOnTop: Bool {
            if case .needsYou = top.state { return others.isEmpty }
            return false
        }
    }

    struct Project: Identifiable {
        let identity: ProjectIdentity
        /// The computer lists it, rather than a thread just running there.
        let isListed: Bool
        var families: [Family]
        var id: String { identity.key }
        var waiting: Int { members.filter(\.state.waitsOnReader).count }
        var working: Int { members.filter { $0.state == .working }.count }
        /// "4 threads, 1 needs you".
        var summary: String {
            let count = members.count, waiting = waiting, working = working
            let parts = [
                count == 0 ? "No threads" : count == 1 ? "1 thread" : "\(count) threads",
                waiting == 0 ? nil : waiting == 1 ? "1 needs you" : "\(waiting) need you",
                working == 0 ? nil : "\(working) working",
            ]
            return parts.compactMap(\.self).joined(separator: ", ")
        }
        private var members: [Entry] { families.flatMap { [$0.top] + $0.others } }
    }

    private(set) var waiting: [Entry] = []
    private(set) var projects: [Project] = []
    private(set) var ended: [Entry] = []
    private(set) var archived: [Entry] = []

    /// `filter` narrows it to one project, by key.
    init(_ connection: ServerConnection, filter: String? = nil) {
        var open: [Entry] = []
        for info in connection.sessions {
            if let filter, connection.projectKey(of: info) != filter { continue }
            let entry = Entry(info: info, state: connection.state(of: info))
            if info.isArchived {
                archived.append(entry)
            } else if entry.state == .ended && !info.isPinned {
                ended.append(entry)
            } else {
                if entry.state.waitsOnReader { waiting.append(entry) }
                open.append(entry)
            }
        }
        waiting.sort(by: Self.newerFirst)
        ended.sort(by: Self.newerFirst)
        archived.sort(by: Self.newerFirst)

        let starters = Self.starters(among: open, on: connection)
        var families: [String: Family] = [:]
        for entry in open where starters[entry.id] == nil {
            families[entry.id] = Family(top: entry, activity: entry.info.activityAt)
        }
        for entry in open {
            guard let starter = starters[entry.id], var family = families[starter] else { continue }
            family.others.append(entry)
            family.activity = max(family.activity, entry.info.activityAt)
            families[starter] = family
        }
        let byProject = Dictionary(grouping: families.values) { connection.projectKey(of: $0.top.info) }
        projects = Self.identities(on: connection).compactMap { identity, isListed in
            if let filter, identity.key != filter { return nil }
            var held = byProject[identity.key] ?? []
            // Without threads, only a project of the computer's is worth a line.
            if held.isEmpty && !isListed { return nil }
            for index in held.indices { held[index].others.sort { $0.info.createdAt < $1.info.createdAt } }
            held.sort { left, right in
                if left.top.info.isPinned != right.top.info.isPinned { return left.top.info.isPinned }
                if left.activity != right.activity { return left.activity > right.activity }
                return Self.newerFirst(left.top, right.top)
            }
            return Project(identity: identity, isListed: isListed, families: held)
        }
    }

    static func matches(_ needle: String, on connection: ServerConnection, filter: String? = nil) -> [Entry] {
        connection.sessions
            .filter { (filter == nil || connection.projectKey(of: $0) == filter) && connection.matches($0, needle) }
            .map { Entry(info: $0, state: connection.state(of: $0)) }
            .sorted(by: newerFirst)
    }

    /// Most recently active first, and one fixed order between threads that tie.
    private static func newerFirst(_ left: Entry, _ right: Entry) -> Bool {
        if left.info.activityAt != right.info.activityAt { return left.info.activityAt > right.info.activityAt }
        if left.info.createdAt != right.info.createdAt { return left.info.createdAt > right.info.createdAt }
        return left.id < right.id
    }

    /// The computer's own projects as its sidebar has them, then the folders
    /// it doesn't list that threads run in, by name.
    static func identities(on connection: ServerConnection) -> [(identity: ProjectIdentity, isListed: Bool)] {
        // An older computer names a project on its threads but not in its
        // project list: there, a thread's folder says which project that is.
        var keyByPath: [String: String] = [:]
        for info in connection.sessions {
            if let id = info.projectId, !id.isEmpty, let cwd = info.cwd, keyByPath[cwd] == nil {
                keyByPath[cwd] = ProjectIdentity.key(projectId: id, cwd: cwd)
            }
        }
        var found: [(identity: ProjectIdentity, isListed: Bool)] = []
        var seen: Set<String> = []
        for project in connection.projects {
            let key = project.projectId.map { ProjectIdentity.key(projectId: $0, cwd: project.path) }
                ?? keyByPath[project.path] ?? ProjectIdentity.key(projectId: nil, cwd: project.path)
            guard seen.insert(key).inserted else { continue }
            found.append((ProjectIdentity(key: key, name: project.name, path: project.path), true))
        }
        var others: [ProjectIdentity] = []
        for info in connection.sessions {
            let key = connection.projectKey(of: info)
            guard seen.insert(key).inserted else { continue }
            others.append(ProjectIdentity(key: key, name: connection.projectLabel(of: info) ?? "General", path: info.cwd))
        }
        others.sort { left, right in
            let order = left.name.localizedStandardCompare(right.name)
            return order == .orderedSame ? left.key < right.key : order == .orderedAscending
        }
        return found + others.map { ($0, false) }
    }

    /// Each thread an agent started, to the thread at the top of its family.
    /// Both must be in the same project and still open.
    private static func starters(among open: [Entry], on connection: ServerConnection) -> [String: String] {
        guard open.contains(where: { $0.info.startedBy != nil }) else { return [:] }
        let byId = Dictionary(open.map { ($0.id, $0.info) }, uniquingKeysWith: { first, _ in first })
        var tops: [String: String] = [:]
        for entry in open {
            var top: String?
            var at = entry.info
            // A loop ends the climb.
            var climbed: Set<String> = [entry.id]
            while let id = at.startedBy, let starter = byId[id],
                  connection.projectKey(of: starter) == connection.projectKey(of: entry.info), climbed.insert(id).inserted {
                top = starter.sessionId
                at = starter
            }
            tops[entry.id] = top
        }
        return tops
    }
}
