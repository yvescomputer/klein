import SwiftUI

/// The whole app: the list of threads and the thread that is open,
/// one after the other on a phone, side by side where there is room.
struct RootView: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.fold) private var fold
    @Environment(AppModel.self) private var model
    /// The computer used last: the app wears its look, and new threads go there.
    @AppStorage("selected-server") private var selectedId = ""
    /// The one computer the list shows. Empty for all of them.
    @AppStorage("listed-server") private var listedId = ""
    @State private var navigator = Navigator()
    @State private var showsSettings = false
    @State private var showsScreens = false
    /// Picked in that list; opens once the list is out of the way.
    @State private var pickedScreen: ScreenTarget?

    private var selected: ServerConnection? {
        model.connections.first { $0.server.id.uuidString == selectedId } ?? model.connections.first
    }

    /// The computers whose threads are listed.
    private var shown: [ServerConnection] {
        let one = model.connections.filter { $0.server.id.uuidString == listedId }
        return one.isEmpty ? model.connections : one
    }

    var body: some View {
        @Bindable var model = model
        GeometryReader { proxy in
            if selected == nil {
                WelcomeView(onPair: pair)
            } else if Fold.isWide(proxy.size.width, fold: fold) {
                Spread {
                    list(pushes: false)
                } trailing: {
                    page
                }
            } else {
                list(pushes: true)
            }
        }
        .overlay(alignment: .top) {
            if let pairing = model.lastPairing {
                Notice(text: "Paired with \(pairing.name)", symbol: "checkmark")
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .animation(.spring(duration: 0.35), value: model.lastPairing)
        .modifier(ThreadQuestions(navigator: navigator))
        .sheet(isPresented: $model.scannerPresented) {
            PairView(problem: model.pairingError) { pairing in
                try model.pair(pairing)
                model.pairingError = nil
                model.scannerPresented = false
            }
        }
        .sheet(isPresented: $showsSettings) { SettingsView() }
        .sheet(isPresented: $showsScreens, onDismiss: {
            model.screen = pickedScreen
            pickedScreen = nil
        }) {
            ScreenList { target in
                pickedScreen = target
                showsScreens = false
            }
        }
        .sheet(item: $navigator.newThread) { request in
            NewThreadView(connection: request.connection, path: request.path) { controller in
                navigator.newThread = nil
                if let connection = controller.ownerConnection, connection !== selected { select(connection) }
                navigator.cancelOpen()
                navigator.chat = controller
            }
        }
        .fullScreenCover(item: $model.screen) { target in
            ScreenView(target: target, look: colorScheme) { handedBack in
                model.screen = nil
                guard handedBack, let id = target.handoff?.sessionId, navigator.chat?.sessionId != id else { return }
                model.chatLink = ChatLink(sessionId: id, server: target.connection.server.id.uuidString)
            }
            // The cover has a window of its own to read the crease from.
            .readsFold()
        }
        .modifier(RootTasks(navigator: navigator, selected: selected, shown: shown, onSelect: select, onScreen: present))
    }

    // MARK: - pages

    private func list(pushes: Bool) -> some View {
        NavigationStack {
            Group {
                if let selected {
                    ThreadsView(
                        shown: shown, home: shown.count == 1 ? shown[0] : selected, navigator: navigator, onSelect: show,
                        onSettings: { showsSettings = true }, onScreens: openScreens, onPair: pair
                    )
                }
            }
            .navigationDestination(item: pushes ? $navigator.chat : .constant(nil)) { chat($0).id(ObjectIdentifier($0)) }
        }
        .duoVerticalToolbar(pushes)
    }

    /// Beside the list: the open thread, or a quiet page.
    private var page: some View {
        NavigationStack {
            if let controller = navigator.chat {
                chat(controller).id(ObjectIdentifier(controller))
            } else {
                VStack(spacing: 14) {
                    PetPerch(activity: .resting, height: 72)
                    Text("No Thread Open").font(.klein(.title3).weight(.semibold)).foregroundStyle(Theme.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background { BackdropLayer() }
            }
        }
        .duoVerticalToolbar(true)
    }

    private func chat(_ controller: SessionController) -> some View {
        ChatView(controller: controller, navigator: navigator)
    }

    // MARK: - going places

    private func pair() {
        model.pairingError = nil
        model.scannerPresented = true
    }

    /// The reader picks what the list shows.
    private func show(_ connection: ServerConnection?) {
        navigator.cancelOpen()
        listedId = connection?.server.id.uuidString ?? ""
        if let connection { selectedId = connection.server.id.uuidString }
    }

    /// A thread was started there, or a link leads there. A list of one other
    /// computer turns to it; a list of all of them has it already.
    private func select(_ connection: ServerConnection) {
        // Not where the selection changes: a link picks the computer, then opens its thread.
        navigator.cancelOpen()
        selectedId = connection.server.id.uuidString
        if !listedId.isEmpty { listedId = selectedId }
    }

    /// One computer opens at once; several, or one that can't, are a list.
    private func openScreens() {
        let entries = ScreenDirectory.entries(model.connections)
        if entries.count == 1, let only = entries.first, only.available {
            model.screen = only.target
        } else {
            showsScreens = true
        }
    }

    private func present(_ target: ScreenTarget) {
        showsSettings = false
        navigator.newThread = nil
        if showsScreens {
            pickedScreen = target
            showsScreens = false
        } else {
            model.screen = target
        }
    }
}

/// What goes on behind the pages: following the computers, and opening links.
private struct RootTasks: ViewModifier {
    @Environment(AppModel.self) private var model
    @Environment(\.scenePhase) private var scenePhase
    let navigator: Navigator
    let selected: ServerConnection?
    let shown: [ServerConnection]
    let onSelect: (ServerConnection) -> Void
    let onScreen: (ScreenTarget) -> Void

    private struct Following: Equatable {
        let servers: [UUID]
        let isActive: Bool
    }

    private struct Look: Equatable {
        let server: UUID?
        let appearance: AppearanceInfo?
    }

    func body(content: Content) -> some View {
        content
            // The computer's themes and pets: the app looks like the desktop
            // app it is paired with.
            .task(id: Look(server: selected?.server.id, appearance: selected?.appearance)) {
                guard let selected, let info = selected.appearance else { return }
                ThemeStore.shared.adopt(info, computer: selected.server.name)
                await PetStore.shared.adopt(info, computer: selected.server.name) { try await selected.petSheet($0) }
            }
            // The computer says when something changes; this is for older ones
            // that don't, and in case a message was missed.
            .task(id: Following(servers: shown.map(\.server.id), isActive: scenePhase == .active)) {
                guard scenePhase == .active else { return }
                await withTaskGroup(of: Void.self) { group in
                    for connection in shown { group.addTask { await follow(connection) } }
                }
            }
            .task(id: model.lastPairing?.id) {
                guard let pairing = model.lastPairing else { return }
                model.connections.first { $0.server.id == pairing.serverId }.map(onSelect)
                navigator.chat = nil
                Haptics.success()
                try? await Task.sleep(for: .seconds(2.4))
                if model.lastPairing?.id == pairing.id { model.lastPairing = nil }
            }
            .task(id: model.chatLink?.id) {
                guard let link = model.chatLink else { return }
                await open(link)
                if model.chatLink?.id == link.id { model.chatLink = nil }
            }
            .task(id: model.screenLink?.id) {
                guard let link = model.screenLink else { return }
                await open(link)
                if model.screenLink?.id == link.id { model.screenLink = nil }
            }
            .task { await openForTests() }
            .onChange(of: navigator.chat) { left, current in
                left?.leftAt = Date()
                for connection in model.connections {
                    connection.activeSessionId = current?.ownerConnection === connection ? current?.sessionId : nil
                    connection.releaseIdleControllers(keeping: current)
                }
            }
            // The computer was forgotten while one of its threads was open.
            .onChange(of: model.connections.map(\.id)) {
                guard let chat = navigator.chat else { return }
                let paired = model.connections.contains { $0 === chat.ownerConnection || $0.controller(for: chat.sessionId) === chat }
                if !paired { navigator.chat = nil }
            }
    }

    private func follow(_ connection: ServerConnection) async {
        if connection.status == .connected && !connection.recentlyConnected { await connection.refreshWorkspace() }
        while !Task.isCancelled {
            try? await Task.sleep(for: .seconds(connection.hasPushSync ? 30 : 4))
            if Task.isCancelled { return }
            if connection.status == .connected { await connection.refreshWorkspace() }
            connection.releaseIdleControllers(keeping: navigator.chat)
        }
    }

    /// Waits a while for one of them to answer.
    private func wait(for candidates: [ServerConnection]) async {
        for _ in 0..<20 where !candidates.contains(where: { $0.status == .connected }) && !candidates.allSatisfy(\.status.needsUser) {
            try? await Task.sleep(for: .seconds(0.5))
            if Task.isCancelled { return }
        }
    }

    private func fail(_ title: String, _ message: String) {
        Haptics.failure()
        navigator.failure = Failure(title: title, message: message)
    }

    private func unpaired(_ server: String?) -> String {
        server.map { "No paired computer is called “\($0)”. Pair it, then open the link again." }
            ?? "Pair a computer first, then open the link again."
    }

    private func open(_ link: ChatLink) async {
        let title = "Couldn’t open the thread"
        let candidates = model.connections.filter { link.names($0.server) }
        guard !candidates.isEmpty else { return fail(title, unpaired(link.server)) }
        await wait(for: candidates)
        if Task.isCancelled { return }
        for connection in candidates where connection.status == .connected {
            guard let info = try? await connection.findSession(link.sessionId) else { continue }
            if Task.isCancelled { return }
            onSelect(connection)
            navigator.chat = nil
            navigator.open(info, on: connection)
            return
        }
        let names = candidates.map(\.server.name).joined(separator: ", ")
        fail(title, candidates.contains { $0.status == .connected }
            ? "\(names) has no thread \(link.sessionId). It may have been closed." : "\(names) can’t be reached over Tailscale right now.")
    }

    private func open(_ link: ScreenURL) async {
        let title = "Couldn’t open the screen"
        let candidates = model.connections.filter { $0.server.isNamed(link.server) }
        guard !candidates.isEmpty else { return fail(title, unpaired(link.server)) }
        await wait(for: candidates)
        for connection in candidates where connection.status == .connected {
            await connection.refreshRemote()
            if Task.isCancelled { return }
            if let id = link.handoff {
                guard let handoff = connection.handoffs.first(where: { $0.id == id }) else { continue }
                return onScreen(ScreenRequest(handoff: handoff, connection: connection).target)
            }
            if let entry = ScreenDirectory.entries([connection]).first(where: { $0.computer == link.computer }) {
                if entry.available { return onScreen(entry.target) }
                return fail("Couldn’t open \(entry.name)", entry.reason ?? "Its screen can’t be opened right now.")
            }
        }
        fail(title, link.handoff != nil ? "The agent no longer needs you there." : "That computer can’t be reached right now.")
    }

    /// Test hooks: `-autoOpenFirstSession` goes to the first live thread once
    /// connected; `-autoOpenNewTask` opens the new-thread sheet.
    private func openForTests() async {
        let opensThread = CommandLine.arguments.contains("-autoOpenFirstSession")
        let opensNew = CommandLine.arguments.contains("-autoOpenNewTask")
        guard opensThread || opensNew else { return }
        for _ in 0..<40 {
            if let connection = model.connections.first(where: { $0.status == .connected }) {
                if opensNew { return navigator.startThread(on: connection) }
                if let info = connection.sessions.first(where: \.live) { return navigator.open(info, on: connection) }
            }
            try? await Task.sleep(for: .seconds(0.5))
        }
    }
}
