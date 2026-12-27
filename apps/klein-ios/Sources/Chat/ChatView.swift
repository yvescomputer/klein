import SwiftUI

/// One thread: what was said, and the place to answer.
struct ChatView: View {
    @Environment(AppModel.self) private var model
    let controller: SessionController
    let navigator: Navigator

    /// Bumped by each send, which takes the feed back to its end.
    @State private var sends = 0
    @State private var basket: AttachmentBasket
    @State private var picker = AttachmentPickerState()
    @State private var asksToDrop = false
    @FocusState private var writing: Bool
    /// How the last turn ended, while that is news: the pet shows it a while.
    @State private var settled: PetActivity?
    /// Where the bar at the bottom begins, on the screen.
    @State private var barTop: CGFloat = .infinity

    init(controller: SessionController, navigator: Navigator) {
        self.controller = controller
        self.navigator = navigator
        _basket = State(initialValue: AttachmentBasket(limit: { controller.uploadLimit }) { name, data in
            try await controller.uploadAttachment(name: name, data: data)
        })
    }

    var body: some View {
        ChatFeed(controller: controller, waits: waits, sends: sends, barTop: barTop) {
            sends &+= 1
            Task { await controller.continueAfterLimit() }
        }
        .modifier(OpensFiles(controller: controller))
        .floatingBar {
            bar
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { barTop = $0 }
        }
        .background { BackdropLayer() }
        .solidBar(BackdropStore.shared.image == nil)
        .title(controller.info?.displayTitle ?? controller.firstPromptTitle ?? "New Thread", subtitle: place)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { toolbar }
        .confirmationDialog(AttachmentBasket.dropTitle(basket.failedCount), isPresented: $asksToDrop, titleVisibility: .visible) {
            Button(basket.failedCount == 1 ? "Send Without It" : "Send Without Them") { send(dropFailed: true) }
            Button("Cancel", role: .cancel) {}
        }
        .modifier(AttachmentPickers(basket: basket, serverName: controller.serverName, picker: $picker))
        .onChange(of: controller.busy) { _, busy in settled = busy ? nil : ending }
        .task(id: settled) {
            guard settled != nil else { return }
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { settled = nil }
        }
        .onChange(of: controller.pendingPermissions.isEmpty) { _, isEmpty in
            // The keyboard would cover the answer's buttons.
            if !isEmpty { writing = false }
        }
    }

    /// Which project, and which computer when there are several.
    private var place: String {
        let project = controller.projectName ?? ""
        guard model.connections.count > 1 else { return project }
        return project.isEmpty ? controller.serverName : "\(project) on \(controller.serverName)"
    }

    // MARK: - bars

    @ToolbarContentBuilder
    private var toolbar: some ToolbarContent {
        ToolbarItem(placement: .topBarTrailing) {
            Menu("Thread", systemImage: "ellipsis") {
                Section {
                    Text(agent)
                    if let contextUse { Text(contextUse) }
                }
                if let info = controller.info, let connection = controller.ownerConnection {
                    ThreadActions(ref: ThreadRef(info: info, connection: connection), navigator: navigator)
                }
                if controller.hasAssistantReply {
                    Section {
                        Button("Copy Last Reply", systemImage: "square.on.square") {
                            UIPasteboard.general.string = controller.lastAssistantReply()
                            Haptics.selection()
                        }
                    }
                }
            }
            .accessibilityIdentifier("thread-menu")
        }
        .duoAxis(.vertical)
    }

    /// "Claude Code, Opus 5.6".
    private var agent: String {
        let name = ProviderStyle.name(controller.provider)
        guard let model = controller.model ?? controller.info?.model else { return name }
        return "\(name), \(controller.ownerConnection?.modelLabel(model, provider: controller.provider) ?? ModelList.formatModelName(model))"
    }

    /// "Context 38% full, 76k of 200k tokens".
    private var contextUse: String? {
        guard let used = controller.usage?.contextUsed, used > 0 else { return nil }
        let models = controller.ownerConnection?.cachedModels(provider: controller.provider) ?? []
        let current = controller.model.map { models.named($0) } ?? models.first { $0.isDefault == true }
        guard let window = controller.usage?.contextWindow ?? current?.contextWindow, window > 0 else {
            return "\(compactCount(used)) tokens of context"
        }
        return "Context \(Int((used / window * 100).rounded()))% full, \(compactCount(used)) of \(compactCount(window)) tokens"
    }

    private var bar: some View {
        VStack(spacing: 10) {
            if let notice { notice }
            if ended, !controller.lostContact {
                Text("This session has ended").font(.klein(.subheadline)).foregroundStyle(Theme.secondary).padding(.bottom, 8)
            }
            ForEach(screenRequests) { request in
                HandoffPanel(request: request) {
                    writing = false
                    model.screen = request.target
                }
                .transition(.panel)
            }
            if !controller.pendingPermissions.isEmpty {
                RequestPanel(controller: controller, onStop: controller.busy ? stop : nil)
                    .transition(.panel)
            } else if controller.live {
                ChatComposer(controller: controller, basket: basket, picker: $picker, writing: $writing, onSend: { send() }, onStop: stop)
                    .transition(.panel)
            }
        }
        .frame(maxWidth: Metrics.readableWidth)
        // The pet sits on whatever is there.
        .overlay(alignment: .topTrailing) {
            // The guide has to be on the outside, or the pet sinks into the panel.
            Group { if hasSeat { PetPerch(activity: petActivity) } }
                .alignmentGuide(.top) { $0[.bottom] - 4 }
                .padding(.trailing, 28)
        }
        .padding(.horizontal, 12)
        .padding(.top, 8)
        .padding(.bottom, 8)
        .frame(maxWidth: .infinity)
        .animation(.spring(duration: 0.32), value: controller.pendingPermissions)
        .animation(.spring(duration: 0.32), value: screenRequests.map(\.id))
    }

    private var ended: Bool { !controller.live }

    /// A notice alone is too small to sit on.
    private var hasSeat: Bool { notice == nil && (controller.live || waits) }

    /// Where this thread's agent waits for someone at a screen.
    private var screenRequests: [ScreenRequest] {
        guard let connection = controller.ownerConnection else { return [] }
        return ScreenDirectory.requests([connection]).filter { $0.handoff.sessionId == controller.sessionId }
    }

    /// What the reader should know about the session or the way to it.
    private var notice: Notice? {
        if controller.lostContact { return Notice(text: "No longer running on \(controller.serverName)", symbol: "moon.zzz") }
        if ended { return nil }
        switch controller.connectionStatus {
        case .connected: return nil
        case .connecting, .reconnecting: return Notice(text: "Reconnecting…", working: true)
        case .offline:
            return Notice(text: controller.handoffProvider == nil ? "Offline. Messages send when you’re back." : "Offline", symbol: "wifi.slash")
        case .revoked: return Notice(text: "Pairing revoked. Pair this computer again.", symbol: "exclamationmark.triangle")
        case .incompatible: return Notice(text: "Update needed. See the thread list.", symbol: "arrow.down.circle")
        case .blocked(let reason): return Notice(text: reason, symbol: "exclamationmark.triangle")
        }
    }

    // MARK: - the pet

    private var waits: Bool { !controller.pendingPermissions.isEmpty || !screenRequests.isEmpty }

    private var petActivity: PetActivity {
        if waits { return .waiting }
        return controller.busy ? .running : settled ?? .idle
    }

    /// How the turn that just settled went, from the end of the transcript.
    private var ending: PetActivity? {
        for item in controller.items.reversed() {
            switch item.content {
            case .notice(let level, _, _) where level == "error": return .failed
            case .turnEnd(let reason, let tokens, let elapsed, _):
                return Turn.End(stopReason: reason, tokens: tokens, elapsed: elapsed, at: item.at).wasStopped ? nil : .done
            case .user: return nil
            default: continue
            }
        }
        return nil
    }

    // MARK: - doing

    private func stop() {
        Haptics.impact()
        Task { await controller.interrupt() }
    }

    private func send(dropFailed: Bool = false) {
        guard !controller.handoffSending else { return }
        if basket.failedCount > 0 && !dropFailed {
            asksToDrop = true
            return
        }
        let text = controller.draft, files = basket.readyPaths
        sends &+= 1
        Haptics.impact()
        guard let target = controller.handoffProvider else {
            controller.draft = ""
            basket.clear()
            Task { await controller.send(text, attachments: files) }
            return
        }
        // The old session and this draft stay should the new agent not start.
        Task {
            guard controller.handoffProvider == target, await controller.send(text, attachments: files) else { return }
            if controller.draft == text { controller.draft = "" }
            basket.clear()
        }
    }
}

extension AnyTransition {
    static var panel: AnyTransition { .move(edge: .bottom).combined(with: .opacity) }
}

extension SessionController: Hashable {
    nonisolated static func == (lhs: SessionController, rhs: SessionController) -> Bool { lhs === rhs }
    nonisolated func hash(into hasher: inout Hasher) { hasher.combine(ObjectIdentifier(self)) }
}
