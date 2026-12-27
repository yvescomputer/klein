import SwiftUI

/// The inbox: what waits for the reader, then the latest threads. The title
/// says which threads, and tapping it narrows them to a computer or a project;
/// the bar at the bottom searches and starts.
struct ThreadsView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.fold) private var fold
    /// The computers whose threads are listed.
    let shown: [ServerConnection]
    /// The one used last: where a new thread goes unless another is chosen.
    let home: ServerConnection
    let navigator: Navigator
    /// One computer, or all of them.
    let onSelect: (ServerConnection?) -> Void
    let onSettings: () -> Void
    let onScreens: () -> Void
    let onPair: () -> Void

    @State private var query = ""
    /// Only this project, by its id.
    @State private var filter: String?
    @State private var width: CGFloat = 390
    /// Families whose subthreads are shown.
    @State private var unfolded: Set<String> = []

    /// The latest threads before "Earlier".
    private static let preview = 8

    private var needle: String { query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var showsAll: Bool { shown.count == model.connections.count }

    var body: some View {
        let projects = ProjectChoice.gather(shown)
        let active = projects.first { $0.id == filter }
        let says = ThreadRow.Says(project: active == nil && projects.count > 1)
        let title = active?.name ?? (showsAll ? "Threads" : home.server.name)
        List {
            if needle.isEmpty {
                threads(Inbox(shown, project: active), says: says, isFiltered: active != nil)
            } else {
                ForEach(Inbox.matches(needle, on: shown, project: active)) { ThreadRow(entry: $0, navigator: navigator, says: says) }
            }
        }
        // Another list starts at its top.
        .id([filter ?? ""] + shown.map(\.server.id.uuidString))
        .listStyle(.plain)
        .softEdges(solidTop: true)
        .solidBar(BackdropStore.shared.image == nil)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .listSectionSpacing(.compact)
        // Back from another page, the end of the list has slipped under the bar.
        .contentMargins(.bottom, 44, for: .scrollContent)
        .environment(\.defaultMinListHeaderHeight, 0)
        .environment(\.defaultMinListRowHeight, 1)
        .scrollContentBackground(.hidden)
        .scrollDismissesKeyboard(.immediately)
        .background { BackdropLayer() }
        .overlay { empty(project: active) }
        .animation(.snappy(duration: 0.26), value: shown.map { $0.sessions.map(\.sessionId) })
        .refreshable { await refresh() }
        .searchable(text: $query, prompt: "Search")
        .navigationTitle(title)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ListTitle(
                name: title, hasChoices: model.connections.count > 1 || projects.count > 1,
                inset: fold.hasVerticalBar ? 10 : 6, width: max(120, width - 120)
            ) { choices(projects, active: active) }
            toolbar(projects, active: active)
        }
        .navigationDestination(for: Shelf.self) { shelf in
            ShelfView(shelf: shelf, shown: shown, filter: filter, navigator: navigator)
        }
        // Other computers' threads: nothing carries over.
        .onChange(of: shown.map(\.server.id)) {
            query = ""
            filter = nil
            unfolded = []
        }
    }

    private func refresh() async {
        for connection in shown where connection.status != .connected { connection.wake() }
        let answering = shown.filter { $0.status == .connected }
        await withTaskGroup(of: Void.self) { group in
            for connection in answering { group.addTask { await connection.refreshSessions() } }
        }
        for connection in answering { Task { await connection.refresh() } }
    }

    // MARK: - bars

    /// Which threads to show: all of them, one computer's or one project's.
    @ViewBuilder
    private func choices(_ projects: [ProjectChoice], active: ProjectChoice?) -> some View {
        Toggle("All Threads", isOn: Binding(get: { showsAll && active == nil }, set: { _ in
            filter = nil
            if !showsAll { onSelect(nil) }
        }))
        if model.connections.count > 1 {
            Section("Computers") {
                ComputerChoices(selected: showsAll ? nil : home) { connection in
                    filter = nil
                    onSelect(connection)
                }
            }
        }
        if projects.count > 1 {
            let picker = ForEach(projects) { project in
                Toggle(project.name, isOn: Binding(get: { active?.id == project.id }, set: { filter = $0 ? project.id : nil }))
            }
            // A long list would push the computers out of sight.
            if projects.count > 6 { Menu("Projects") { picker } } else { Section("Projects") { picker } }
        }
    }

    /// Where the compose button starts a thread.
    private func start(in project: ProjectChoice?) {
        if let place = project?.start(preferring: home) {
            navigator.startThread(on: place.connection, in: place.identity.path ?? "")
        } else if let connection = home.status == .connected ? home : shown.first(where: { $0.status == .connected }) {
            navigator.startThread(on: connection)
        }
    }

    @ToolbarContentBuilder
    private func toolbar(_ projects: [ProjectChoice], active: ProjectChoice?) -> some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu("More", systemImage: "ellipsis") {
                Button("Screens", action: onScreens).accessibilityIdentifier("screens")
                Button("Settings", action: onSettings).accessibilityIdentifier("settings")
            }
            .accessibilityIdentifier("more")
        }
        .duoAxis(.vertical)

        if #available(iOS 26.0, *) {
            DefaultToolbarItem(kind: .search, placement: .bottomBar)
            ToolbarSpacer(.flexible, placement: .bottomBar)
        } else {
            ToolbarItem(placement: .bottomBar) { Spacer() }
        }
        ToolbarItem(placement: .bottomBar) {
            Menu {
                Section("New Thread In") {
                    ForEach(projects) { project in
                        Button(project.name) { start(in: project) }.disabled(project.start(preferring: home) == nil)
                    }
                }
            } label: {
                Label("New Thread", systemImage: "square.and.pencil")
            } primaryAction: {
                start(in: active)
            }
            .disabled(!shown.contains { $0.status == .connected })
            .accessibilityIdentifier("new-thread")
        }
    }

    // MARK: - the list

    @ViewBuilder
    private func threads(_ inbox: Inbox, says: ThreadRow.Says, isFiltered: Bool) -> some View {
        let requests = ScreenDirectory.requests(model.connections)
        ForEach(troubled) { connection in
            if let trouble = ConnectionTrouble(connection, onPair: onPair) { TroubleRow(trouble: trouble) }
        }
        // Whichever computer it is on: an agent has stopped for this. Narrowed
        // to one project, the list is about that project alone.
        let elsewhere = isFiltered ? [] : Inbox.waiting(on: model.connections.filter { one in !shown.contains { $0 === one } })
        // Its line is the screen's, unless it wants an answer too.
        let waiting = inbox.waiting.filter { entry in
            entry.state != .handedOff || !requests.contains { $0.handoff.sessionId == entry.info.sessionId }
        }
        let needsReader = !requests.isEmpty || !waiting.isEmpty || !elsewhere.isEmpty
        if needsReader {
            Section {
                SectionTitle("Needs You").headingRow()
                ForEach(requests) { request in
                    HandoffRow(request: request) { model.screen = request.target }
                }
                ForEach(waiting) { ThreadRow(entry: $0, navigator: navigator, says: says).id("waiting-\($0.id)") }
                ForEach(elsewhere) { entry in
                    ThreadRow(entry: entry, navigator: navigator, says: ThreadRow.Says(project: true, computer: true))
                        .id("waiting-\(entry.id)")
                }
            }
            .listSectionSeparator(.hidden)
        }
        let latest = Self.latest(inbox.threads, isWhole: isFiltered)
        let hasEarlier = inbox.threads.count > latest.count || !inbox.ended.isEmpty
        Section {
            if needsReader, !latest.isEmpty { SectionTitle("Recent").headingRow() }
            ForEach(latest) { family($0, says: says) }
        }
        .listSectionSeparator(.hidden)
        if hasEarlier || !inbox.working.isEmpty || !inbox.archived.isEmpty {
            Section {
                // The room that tells them from the threads above.
                Color.clear.frame(height: 14).listRowInsets(EdgeInsets()).listRowBackground(Color.clear).listRowSeparator(.hidden).accessibilityHidden(true)
                if !inbox.working.isEmpty { ShelfLink(shelf: .working, count: inbox.working.count) }
                if hasEarlier {
                    ShelfLink(shelf: .earlier)
                } else if !inbox.archived.isEmpty {
                    ShelfLink(shelf: .archived)
                }
            }
            .listSectionSeparator(.hidden)
        }
    }

    /// Whose trouble belongs in the list. Of several computers, one that is
    /// off is no news: its threads are dimmed. One that needs the reader is.
    private var troubled: [ServerConnection] {
        guard showsAll else { return shown }
        if shown.allSatisfy({ $0.status == .offline }) { return [home] }
        return shown.filter { $0.status != .offline }
    }

    /// Every pinned thread and the latest others. Two more are no reason to
    /// open a page.
    fileprivate static func latest(_ threads: [Inbox.Family], isWhole: Bool) -> [Inbox.Family] {
        let count = threads.prefix { $0.top.info.isPinned }.count + preview
        return isWhole || threads.count <= count + 2 ? threads : Array(threads.prefix(count))
    }

    @ViewBuilder
    private func family(_ family: Inbox.Family, says: ThreadRow.Says) -> some View {
        FamilyRows(family: family, navigator: navigator, says: says, isOpen: unfolded.contains(family.id)) { toggle(family.id) }
    }

    @ViewBuilder
    private func empty(project: ProjectChoice?) -> some View {
        if !needle.isEmpty {
            if Inbox.matches(needle, on: shown, project: project).isEmpty { ContentUnavailableView.search(text: needle) }
        } else if shown.allSatisfy({ $0.sessions.isEmpty }) {
            if shown.contains(where: { $0.loaded && $0.status == .connected }) {
                ContentUnavailableView {
                    Label("No Threads", systemImage: "text.bubble")
                } description: {
                    Text(shown.count > 1 ? "Start one here and it runs on the computer you choose." : "Start one here and it runs on \(home.server.name).")
                } actions: {
                    Button("New Thread") { start(in: nil) }
                        .buttonStyle(.klein(.primary))
                }
            } else if shown.contains(where: { !$0.loaded && ConnectionTrouble($0, onPair: onPair) == nil }) {
                ProgressView().controlSize(.large)
            }
        }
    }

    private func toggle(_ id: String) {
        Haptics.selection()
        withAnimation(.snappy(duration: 0.24)) {
            if unfolded.remove(id) == nil { unfolded.insert(id) }
        }
    }
}

// MARK: - pieces of the list

/// A thread, and behind one line the threads its agent started.
private struct FamilyRows: View {
    let family: Inbox.Family
    let navigator: Navigator
    let says: ThreadRow.Says
    let isOpen: Bool
    let onToggle: () -> Void

    var body: some View {
        ThreadRow(entry: family.top, navigator: navigator, says: says)
            .listRowSeparator(family.others.isEmpty ? .automatic : .hidden, edges: .bottom)
        if !family.others.isEmpty {
            MoreRow(title: title, open: isOpen, action: onToggle)
            if isOpen {
                // They run where the thread above them does.
                ForEach(family.others) { ThreadRow(entry: $0, navigator: navigator, says: ThreadRow.Says(project: false), indent: 18) }
            }
        }
    }

    private var title: String {
        let count = family.others.count == 1 ? "1 subthread" : "\(family.others.count) subthreads"
        return family.working > 0 ? "\(count), \(family.working) working" : count
    }
}

struct SectionTitle: View {
    let text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.klein(.title3).weight(.semibold))
            .foregroundStyle(Theme.label)
            .lineLimit(1)
            .textCase(nil)
            .padding(.vertical, 4)
            .accessibilityAddTraits(.isHeader)
    }
}

extension View {
    /// The line under a row ends where its text does.
    func dividerUnderText() -> some View { alignmentGuide(.listRowSeparatorTrailing) { $0[.trailing] } }

    /// A heading is a row of its own: the list would pin a real one, on top of
    /// the row that is scrolling away under it.
    func headingRow() -> some View {
        listRowInsets(EdgeInsets(top: 18, leading: Metrics.margin, bottom: 2, trailing: Metrics.margin))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
    }
}

/// Which threads these are: a button that opens the menu to pick others. It is
/// drawn here, as the system marks a title with a menu only while it is small.
private struct ListTitle<Choices: View>: ToolbarContent {
    let name: String
    /// With one computer and one project there is nothing to pick.
    let hasChoices: Bool
    /// How far the bar sets its items in from where the list's headings start.
    let inset: CGFloat
    /// The bar puts an item that doesn't fit behind "…", so a long name is cut short.
    let width: CGFloat
    @ViewBuilder let choices: () -> Choices

    var body: some ToolbarContent {
        if #available(iOS 26.0, *) {
            item(inset: inset).sharedBackgroundVisibility(.hidden)
        } else {
            item(inset: 0)
        }
        // In place of the same name in the middle.
        ToolbarItem(placement: .principal) { Color.clear.frame(width: 1, height: 1).accessibilityHidden(true) }
    }

    private func item(inset: CGFloat) -> some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) {
            Menu(content: choices) {
                HStack(spacing: 6) {
                    Text(name).font(.klein(.title2).weight(.bold)).foregroundStyle(Theme.label)
                    if hasChoices {
                        Image(systemName: "chevron.down")
                            .font(.klein(.footnote).weight(.bold))
                            .foregroundStyle(Theme.secondary)
                    }
                }
                .lineLimit(1)
                .frame(maxWidth: width, alignment: .leading)
                // The bar keeps its height at every text size.
                .dynamicTypeSize(...DynamicTypeSize.xLarge)
                .contentShape(Rectangle())
            }
            .buttonStyle(.kleinContent)
            .padding(.leading, -inset)
            .accessibilityLabel(name)
            .accessibilityHint(hasChoices ? "Picks a computer or a project" : "")
            .accessibilityAddTraits(.isHeader)
            .accessibilityIdentifier("shown")
            .allowsHitTesting(hasChoices)
        }
        .duoAxis(.horizontal)
    }
}

/// The paired computers in a menu. One that doesn't answer says so.
struct ComputerChoices: View {
    @Environment(AppModel.self) private var model
    let selected: ServerConnection?
    /// Where only one that answers is of use.
    var needsConnection = false
    let onSelect: (ServerConnection) -> Void

    var body: some View {
        ForEach(model.connections) { connection in
            Toggle(isOn: Binding(get: { connection === selected }, set: { _ in
                guard connection !== selected else { return }
                Haptics.selection()
                onSelect(connection)
            })) {
                Text(connection.server.name)
                if connection.status != .connected { Text(connection.status.label) }
            }
            .disabled(needsConnection && connection.status != .connected)
        }
    }
}

/// A quiet line that unfolds more of what is above it.
private struct MoreRow: View {
    let title: String
    let open: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Text(title).font(.klein(.subheadline)).foregroundStyle(Theme.secondary)
                Chevron(open: open)
                Spacer(minLength: 0)
            }
            .padding(.vertical, 8)
            .contentShape(Rectangle())
            .dividerUnderText()
        }
        .listRowInsets(EdgeInsets(top: 0, leading: Metrics.margin, bottom: 4, trailing: Metrics.margin))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden, edges: .top)
        .accessibilityValue(open ? "Shown" : "Hidden")
    }
}

/// Threads that are not in the way, each kind on a page of its own.
enum Shelf: String, Hashable {
    /// Still at it: back in the list, at the top, when they finish.
    case working = "Working"
    /// Older than the latest few, and those that have ended.
    case earlier = "Earlier"
    case archived = "Archived"
}

private struct ShelfLink: View {
    let shelf: Shelf
    var count: Int?

    var body: some View {
        NavigationLink(value: shelf) {
            LabeledContent {
                if let count { Text("\(count)").foregroundStyle(Theme.secondary) }
            } label: {
                Text(shelf.rawValue).foregroundStyle(Theme.secondary)
            }
            .font(.klein(.subheadline))
            .frame(minHeight: 32)
        }
        .listRowInsets(EdgeInsets(top: 6, leading: Metrics.margin, bottom: 6, trailing: Metrics.margin))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
        .accessibilityIdentifier("shelf-\(shelf.rawValue)")
    }
}

private struct ShelfView: View {
    let shelf: Shelf
    let shown: [ServerConnection]
    let filter: String?
    let navigator: Navigator
    @State private var unfolded: Set<String> = []

    var body: some View {
        let projects = ProjectChoice.gather(shown)
        let active = projects.first { $0.id == filter }
        let says = ThreadRow.Says(project: active == nil && projects.count > 1)
        let inbox = Inbox(shown, project: active)
        let families = families(inbox, isFiltered: active != nil)
        List {
            Section {
                ForEach(families) { family in
                    FamilyRows(family: family, navigator: navigator, says: says, isOpen: unfolded.contains(family.id)) {
                        withAnimation(.snappy(duration: 0.24)) {
                            if unfolded.remove(family.id) == nil { unfolded.insert(family.id) }
                        }
                    }
                }
                if shelf == .earlier, !inbox.archived.isEmpty { ShelfLink(shelf: .archived) }
            }
            .listSectionSeparator(.hidden)
        }
        .listStyle(.plain)
        .softEdges(solidTop: true)
        .solidBar(BackdropStore.shared.image == nil)
        .environment(\.defaultMinListRowHeight, 1)
        .scrollContentBackground(.hidden)
        .background { BackdropLayer() }
        .overlay {
            if families.isEmpty { ContentUnavailableView(shelf == .working ? "Nothing Running" : "Nothing Here", systemImage: "tray") }
        }
        .animation(.snappy(duration: 0.26), value: families.map(\.id))
        .navigationTitle(shelf.rawValue)
        .navigationBarTitleDisplayMode(.inline)
    }

    private func families(_ inbox: Inbox, isFiltered: Bool) -> [Inbox.Family] {
        let alone = { (entry: Inbox.Entry) in Inbox.Family(top: entry, activity: entry.info.activityAt) }
        switch shelf {
        case .working: return inbox.working
        case .earlier:
            let older = inbox.threads.dropFirst(ThreadsView.latest(inbox.threads, isWhole: isFiltered).count)
            return (older + inbox.ended.map(alone)).sorted { $0.activity > $1.activity }
        case .archived: return inbox.archived.map(alone)
        }
    }
}

// MARK: - when the computer can't be reached

/// Something the reader has to know or do about the connection.
struct ConnectionTrouble {
    let title: String
    let detail: String
    let button: String
    let action: () -> Void

    @MainActor
    init?(_ connection: ServerConnection, onPair: @escaping () -> Void) {
        let name = connection.server.name
        let retry = { connection.retryNow() }
        switch connection.status {
        case .connecting, .reconnecting:
            return nil
        case .connected:
            guard !connection.server.isEncrypted else { return nil }
            self.init(title: "This connection isn’t encrypted", detail: "Pair \(name) again to protect it.", button: "Pair Again", action: onPair)
        case .offline:
            self.init(
                title: "Can’t reach \(name)", detail: "Check that Klein is open there and that Tailscale is connected on both devices.",
                button: "Try Again", action: retry
            )
        case .incompatible(let theirs):
            self.init(
                title: "Update needed",
                detail: theirs > Wire.protocolVersion
                    ? "\(name) runs a newer Klein. Update this app to connect." : "Klein on \(name) is out of date. Update it, then try again.",
                button: "Try Again", action: retry
            )
        case .blocked(let reason):
            self.init(title: "Connection blocked", detail: "\(reason). Pair again to continue.", button: "Pair Again", action: onPair)
        case .revoked:
            self.init(title: "Pairing revoked", detail: "\(name) no longer accepts this phone.", button: "Pair Again", action: onPair)
        }
    }

    private init(title: String, detail: String, button: String, action: @escaping () -> Void) {
        self.title = title
        self.detail = detail
        self.button = button
        self.action = action
    }
}

private struct TroubleRow: View {
    let trouble: ConnectionTrouble

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(trouble.title).font(.klein(.headline)).foregroundStyle(Theme.label)
            Text(trouble.detail).font(.klein(.subheadline)).foregroundStyle(Theme.secondary)
            Button(trouble.button) {
                Haptics.selection()
                trouble.action()
            }
            .buttonStyle(.klein(.secondary, size: .small))
            .padding(.top, 6)
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .background(Theme.quieter, in: RoundedRectangle(cornerRadius: 22, style: .continuous))
        .listRowInsets(EdgeInsets(top: 8, leading: Metrics.margin, bottom: 8, trailing: Metrics.margin))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
}
