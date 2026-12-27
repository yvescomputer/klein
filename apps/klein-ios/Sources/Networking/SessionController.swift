import Foundation
import Observation

/// One row of a chat transcript. Mirrors the flat event rendering of the
/// desktop app: text, dim reasoning, tool lines, file lines, checklist, notices.
/// One tool invocation as the transcript tracks it.
struct ToolCall: Equatable {
    let name: String
    let kind: String
    var detail: String?
    var isQuery: Bool
    var output: String = ""
    /// Characters cut from the front of `output` to keep it bounded.
    var droppedCount = 0
    /// What the subagent this call launched did, one line per tool.
    var steps: [String] = []
    var outcome: String?

    var running: Bool { outcome == nil }
    var failed: Bool { outcome == "error" }
}

/// One settled approval or answered question, kept in the transcript just as
/// the desktop app keeps them. Secret answers are masked before storing.
struct PermissionRecord: Equatable {
    struct Answer: Equatable {
        let label: String
        let value: String
    }

    enum Outcome: Equatable {
        case allowed(scope: String?)
        case denied(reason: String?)
        case answered([Answer])
        case skipped
        case expired
    }

    let requestId: String
    let kind: String
    let title: String
    let detail: String?
    let outcome: Outcome
}

struct ChatItem: Identifiable, Equatable {
    enum Content: Equatable {
        case user(String)
        case assistant(String)
        case reasoning(String)
        case tool(ToolCall)
        case files([FileChange])
        case checklist([ChecklistItem])
        case permission(PermissionRecord)
        case notice(level: String, message: String, continuable: Bool = false)
        case turnEnd(stopReason: String, outputTokens: Double?, elapsed: Double?, media: [ReplyMedia])
    }

    /// How far a message typed on this phone has got.
    enum Delivery: Equatable {
        case sent
        /// Held until the connection is back; goes out on its own.
        case waiting
        /// On the computer, waiting for the running turn to finish.
        case queued
        /// Taken into the running turn instead of waiting for it.
        case steered
        case failed
    }

    let id: String
    var content: Content
    /// Nil for rows rebuilt from a snapshot, which carries no times.
    var at: Date?
    var turnId: String?
    var delivery = Delivery.sent

    /// Rows that fold into a workgroup between messages — tool calls, plus
    /// the reasoning that streams alongside them (desktop semantics).
    var isActivity: Bool {
        switch content {
        case .tool, .reasoning: return true
        default: return false
        }
    }

    var isFileChange: Bool {
        if case .files = content { return true }
        return false
    }
}

/// Live streaming text buffer isolated from `SessionController.items` so rapid
/// token deltas mutate in place (zero CoW copy) and only invalidate the single
/// streaming row instead of the entire chat feed and composer.
@MainActor
@Observable
final class StreamingTextBuffer {
    let id: String
    let at: Date
    var text: String

    init(id: String, text: String, at: Date = Date()) {
        self.id = id
        self.at = at
        self.text = text
    }
}

/// Read model of one hosted session: applies the event stream (and snapshot
/// resets) to a transcript, tracks pending permissions, and issues turns.
@MainActor
@Observable
final class SessionController: Identifiable {
    private(set) var sessionId: String
    private let stableId: String
    private(set) var provider: String
    private(set) var model: String?
    private(set) var items: [ChatItem] = []
    /// Active streaming assistant reply, rendered at the tail of the feed without
    /// mutating `items` until the message settles or another row follows it.
    private(set) var streamingAssistant: StreamingTextBuffer?
    /// Monotonic counter bumped on every append or streaming delta flush so
    /// `ChatFeed` auto-scrolls in O(1) without comparing message strings.
    private(set) var streamTick = 0
    /// First user prompt line, cached so `ChatView`'s nav title never scans `items`.
    private(set) var firstPromptTitle: String?
    /// Cached flag so `ChatView`'s toolbar menu never scans `items` on every delta.
    private(set) var hasAssistantReply = false
    /// True once any item or streaming reply exists in this transcript.
    private(set) var hasContent = false
    /// True while an optimistic `session.create` RPC is still in flight.
    private(set) var isCreating = false
    private(set) var pendingPermissions: [PermissionRequest] = []
    private(set) var respondingTo: Set<String> = []
    private(set) var permissionErrors: [String: String] = [:]
    var canRespondToPermission: Bool {
        live && connectionStatus == .connected && !resyncing && lastSeq >= permissionSnapshotSeq
    }
    private(set) var busy = false
    private(set) var busySince: Date?
    private(set) var live: Bool
    /// The session's permission mode, as the computer last reported it;
    /// nil until it does (older servers only report a change).
    private(set) var permissionMode: String?
    /// Reasoning effort applied to each sent turn; nil = provider default.
    var effort: String? {
        didSet {
            if effort != nil {
                effortWasSet = true
            } else if oldValue != nil {
                effortResetPending = true
            }
        }
    }
    /// False when the provider ignores a reasoning effort (Cursor).
    private(set) var effortSupported: Bool
    /// False when the provider doesn't support changing permission modes.
    private(set) var permissionModesSupported: Bool
    /// False when the provider doesn't support changing models mid-session.
    private(set) var modelChangeSupported: Bool
    /// Latest token/context usage reported by the session.
    private(set) var usage: Usage?
    /// Composer draft preserved while navigating between threads.
    var draft = ""
    /// The current agent keeps its own settings until a handoff is accepted.
    private struct Selection: Equatable {
        let provider: String
        var model: String?
        var effort: String?
    }
    private var selection: Selection?
    private(set) var handoffSending = false
    var handoffProvider: String? { selection?.provider }
    var composerProvider: String { handoffProvider ?? provider }
    var composerModel: String? { selection == nil ? model : selection?.model }
    var composerEffortSupported: Bool {
        selection == nil ? effortSupported : ProviderStyle.takesEffort(composerProvider)
    }
    var composerEffort: String? {
        get { selection == nil ? effort : selection?.effort }
        set {
            guard !handoffSending else { return }
            if selection != nil { selection?.effort = newValue }
            else { effort = newValue }
        }
    }

    var canHandoff: Bool { offers(.handoff) }

    var handoffBlocker: String? {
        if !canHandoff { return "Connect to a computer that supports context handoff." }
        if !live || isCreating || resyncing || replaying { return "Wait for this thread to reconnect." }
        if !backgroundAgents.isEmpty { return "Wait for background work to finish before switching agents." }
        if busy || handoffSending || !pendingPermissions.isEmpty || !outbox.isEmpty || !sending.isEmpty
            || items.contains(where: { $0.delivery == .queued }) {
            return "Wait for this thread to finish or stop it before switching agents."
        }
        return nil
    }

    func chooseProvider(_ target: String) {
        guard !handoffSending else { return }
        if target == provider {
            selection = nil
            unconfirmedHandoff = nil
        } else if target != handoffProvider, handoffBlocker == nil,
                  connection?.providers.contains(where: { $0.provider == target && $0.usable }) == true {
            selection = Selection(provider: target)
        }
    }

    /// A snapshot is authoritative even when a different device initiated the switch.
    private func adoptProvider(_ target: String) {
        guard target != provider else { return }
        let chosen = handoffSending && handoffProvider == target ? selection : nil
        selection = nil
        provider = target
        model = chosen?.model
        effort = chosen?.effort
        effortResetPending = false
        usage = nil
        backgroundAgents.removeAll()
        subagentRows.removeAll()
        finishedSubagents.removeAll()
        unmappedTaskItemIds.removeAll()
    }

    private func divider(_ change: ContextHandoff) -> ChatItem.Content {
        return .notice(level: "handoff", message: "Handed from \(ProviderStyle.name(change.from)) to \(ProviderStyle.name(change.to))")
    }

    /// The server no longer hosts this session (it restarted, or reaped it).
    private(set) var lostContact = false
    private(set) var lastSeq: Int

    private weak var connection: ServerConnection?

    var ownerConnection: ServerConnection? { connection }
    var connectionStatus: ServerConnection.Status { connection?.status ?? .offline }
    var serverName: String { connection?.server.name ?? "the computer" }
    /// The thread as the server lists it: title, folder.
    var info: SessionInfo? { connection?.session(for: sessionId) }
    /// Modes this computer allows for this session.
    var allowedPermissionModes: [ComposerOptions.Mode] {
        connection?.allowedPermissionModes ?? ComposerOptions.modes
    }
    /// Project name for the thread's folder, when known.
    var projectName: String? {
        connection?.projectName(for: folder)
    }

    /// Where the agent works.
    var folder: String? { info?.cwd ?? initialCwd }

    /// Latest assistant reply for Copy Last Reply, computed on demand (never in View body).
    func lastAssistantReply() -> String? {
        if let streaming = streamingAssistant, !streaming.text.isEmpty {
            return streaming.text
        }
        for item in items.reversed() {
            if case .assistant(let text) = item.content { return text }
        }
        return nil
    }

    private var toolItemIds: [String: String] = [:]
    /// Open agent tool calls waiting to be paired with a subagent id (Codex / opencode).
    private var unmappedTaskItemIds: [String] = []
    /// Where a subagent's activity goes.
    private struct SubagentRow {
        let itemId: String
        /// The row is the subagent's own (its launching call, or one made
        /// for it), not a parent's it folds into.
        let own: Bool
        /// Made for it: nothing but its completion closes the row.
        let made: Bool
    }

    /// The row each subagent folds into, by subagent id. Kept once it
    /// completes: a background agent goes on reporting after its launching
    /// call returns.
    private var subagentRows: [String: SubagentRow] = [:]
    private var backgroundAgents: Set<String> = []
    private var streamingMessageId: String?
    private var streamingReasoningId: String?
    /// The reasoning row its reasoning.completed hasn't settled yet; text
    /// arriving in between ends the streaming, not the block.
    private var openReasoningId: String?
    private var lastFinishedMessageId: String?
    /// This turn's plan: providers resend the whole list on every change.
    private var checklistItemId: String?
    /// Streaming deltas buffered until the next cadence flush (25ms, ~40fps) so
    /// high-frequency token, reasoning, and tool stdout bursts don't trigger
    /// 100+ SwiftUI view tree diff passes per second.
    @ObservationIgnored private var pendingText = ""
    @ObservationIgnored private var pendingReasoning = ""
    @ObservationIgnored private var pendingToolOutputOrder: [String] = []
    @ObservationIgnored private var pendingToolOutputs: [String: String] = [:]
    @ObservationIgnored private var flushScheduled = false
    @ObservationIgnored private var lastFlushAt = ContinuousClock.now - .seconds(1)
    @ObservationIgnored private var itemIndexById: [String: Int] = [:]
    @ObservationIgnored private var initialCwd: String?
    @ObservationIgnored private var cancelAfterCreate = false
    @ObservationIgnored private let expectsClientPrompt: Bool
    private static let flushInterval = Duration.milliseconds(12)
    /// Tool output kept per call; earlier output is counted, not kept.
    /// Trimmed back to the limit once it runs `outputSlack` past it, so
    /// the trim (a full character count) runs now and then, not per chunk.
    private static let outputLimit = 16_000
    private static let outputSlack = 4_000
    /// Tools whose only effect is updating the turn's checklist (desktop `CHECKLIST_TOOLS`).
    private static let checklistTools: Set<String> = ["todowrite", "taskcreate", "taskupdate"]
    private var activeTurnId: String?
    private var turnStartedAt: Date?
    /// Turns whose prompt is already in the transcript (or never will be).
    private var knownTurnIds: Set<String> = []
    /// Turns whose outcome is already in the transcript.
    private var settledTurnIds: Set<String> = []
    /// This turn's keyed notices (retry progress), so a newer one replaces its row.
    private var keyedNoticeIds: [String: String] = [:]
    /// Subagents with no row of their own whose finish was announced already:
    /// a Codex agent's outcome can be reported again with its summary.
    private var finishedSubagents: Set<String> = []
    /// Requests seen in this session, kept until recorded as settled in the transcript.
    private var openRequests: [String: PermissionRequest] = [:]
    /// Whether an explicit effort was ever chosen; switching back to Auto sends `null`.
    private var effortWasSet = false
    private var effortResetPending = false
    /// Turns the server hasn't acknowledged yet, oldest first.
    private var outbox: [Outgoing] = []
    /// Turns that will never go out on their own, by turn id; kept for Retry.
    private var undelivered: [String: Outgoing] = [:]
    private var sending: Set<String> = []
    private var resyncing = false
    private var resyncAttempts = 0
    /// A snapshot already accounts for permission events up to this cursor.
    private var permissionSnapshotSeq: Int
    /// While the attach replay walks the thread's events: the snapshot it
    /// ends at, and the prompts it holds by turn id (the event stream
    /// carries no prompts).
    private var replayingTo: Snapshot?
    private var replayedInputs: [String: QueuedTurn.UserInputText] = [:]
    /// Where the opening replay began; past 0, older turns come from the snapshot.
    private let replayedFrom: Int
    /// Opens waiting for the replay to catch up, so the chat appears whole.
    private var replayWaiters: [UUID: CheckedContinuation<Void, Never>] = [:]

    nonisolated var id: String { stableId }

    /// `replay` is "cursor" when the server streams the thread's events
    /// after `afterSeq` right behind this snapshot, "snapshot" when the
    /// snapshot is all there is.
    init(snapshot: Snapshot, replay: String, from afterSeq: Int = 0, connection: ServerConnection) {
        sessionId = snapshot.sessionId
        stableId = snapshot.sessionId
        expectsClientPrompt = false
        provider = snapshot.provider
        self.connection = connection
        live = snapshot.live
        model = snapshot.model
        permissionMode = snapshot.permissionMode
        usage = snapshot.usage
        effortSupported = snapshot.capabilities?.reasoningControls != "none"
        permissionModesSupported = snapshot.capabilities?.permissionModes != "none"
        modelChangeSupported = snapshot.capabilities?.midSessionModelChange != "none"
        permissionSnapshotSeq = snapshot.seq
        let initialPending = snapshot.live ? snapshot.pendingPermissions ?? [] : []
        pendingPermissions = initialPending
        openRequests = Dictionary(uniqueKeysWithValues: initialPending.map { ($0.id, $0) })
        if replay == "cursor" {
            // Rebuilt from the events themselves, tool activity included;
            // approvals are the snapshot's, busy is set from it at the end.
            lastSeq = afterSeq
            replayedFrom = afterSeq
            startReplay(to: snapshot)
        } else {
            lastSeq = snapshot.seq
            replayedFrom = 0
            merge(snapshot)
            adoptActiveTurn(snapshot)
            markQueued(snapshot)
        }
    }

    /// Optimistic controller created on Send tap in `NewSessionSheet` so
    /// `ChatView` opens immediately with the user's message while
    /// `session.create` (+ `initialPrompt`) runs in flight.
    init(
        pendingId: String,
        provider: String,
        cwd: String?,
        model: String?,
        permissionMode: String,
        effort: String?,
        initialText: String,
        attachments: [String],
        turnId: String,
        expectsClientPrompt: Bool,
        connection: ServerConnection
    ) {
        sessionId = pendingId
        stableId = pendingId
        self.expectsClientPrompt = expectsClientPrompt
        self.provider = provider
        initialCwd = cwd
        self.model = model
        self.permissionMode = permissionMode
        self.effort = effort
        effortWasSet = effort != nil
        self.connection = connection
        live = true
        isCreating = true
        effortSupported = ProviderStyle.takesEffort(provider)
        permissionModesSupported = true
        modelChangeSupported = true
        lastSeq = 0
        permissionSnapshotSeq = 0
        replayedFrom = 0

        let trimmed = initialText.trimmingCharacters(in: .whitespacesAndNewlines)
        let names = attachments.map(QueuedTurn.UserInputText.attachmentLine)
        let shown = ([trimmed] + names).filter { !$0.isEmpty }.joined(separator: "\n")
        if !shown.isEmpty {
            var item = ChatItem(id: newId(), content: .user(shown), at: Date())
            item.turnId = turnId
            appendItem(item)
        }
        knownTurnIds.insert(turnId)
        setBusy(true)
    }

    /// Binds an optimistic controller to the real server `Snapshot` returned
    /// by `session.create`, ahead of the session's first streaming events.
    func bindCreated(snapshot: Snapshot) {
        isCreating = false
        sessionId = snapshot.sessionId
        live = snapshot.live
        provider = snapshot.provider
        model = snapshot.model ?? model
        permissionMode = snapshot.permissionMode ?? permissionMode
        if let usage = snapshot.usage { mergeUsage(usage) }
        effortSupported = snapshot.capabilities?.reasoningControls != "none"
        permissionModesSupported = snapshot.capabilities?.permissionModes != "none"
        modelChangeSupported = snapshot.capabilities?.midSessionModelChange != "none"
        permissionSnapshotSeq = snapshot.seq
        lastSeq = snapshot.seq
        adoptPermissions(snapshot)
        merge(snapshot)
        if snapshot.activeTurnId != nil {
            adoptActiveTurn(snapshot, takeStart: true)
        }
        markQueued(snapshot)
        if cancelAfterCreate {
            if !expectsClientPrompt {
                cancelAfterCreate = false
                // On 1-RTT `create-with-prompt`, the server captures `snapshot`
                // right before dispatching `initialPrompt` (`turn.started` lands
                // behind it), so always issue `interrupt()` (safe no-op if idle).
                Task { await self.interrupt() }
            } else {
                // Legacy 2-step create -> prompt: keep `cancelAfterCreate` armed
                // so `deliverInitialPrompt` aborts instead of sending the prompt.
                setBusy(false)
            }
        }
        if !outbox.isEmpty {
            Task { await self.flushOutbox() }
        }
    }

    /// Surfaces a `session.create` failure inside the already-open `ChatView`.
    func failCreation(error: Error, turnId: String) {
        isCreating = false
        live = false
        cancelAfterCreate = false
        setBusy(false)
        setDelivery(.failed, turnId: turnId)
        append(.notice(level: "error", message: friendly(error)))
    }

    /// Sends the optimistic first turn on older servers that don't advertise
    /// `"create-with-prompt"` (the user bubble is already in `items`).
    func deliverInitialPrompt(
        turnId: String,
        text: String,
        attachments: [String],
        effort: String?
    ) async {
        if cancelAfterCreate {
            cancelAfterCreate = false
            setBusy(false)
            items.removeAll { $0.turnId == turnId }
            knownTurnIds.remove(turnId)
            rebuildItemIndex()
            hasContent = !items.isEmpty || streamingAssistant != nil
            streamTick &+= 1
            return
        }
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty else { return }
        let outgoing = Outgoing(
            turnId: turnId,
            provider: provider,
            text: trimmed,
            attachments: attachments,
            effort: effortSupported ? effort : nil,
            clearEffort: false
        )
        outbox.append(outgoing)
        await deliver(outgoing)
    }

    /// When the reader last left the thread. Only a thread the reader has
    /// left is released, never one still being created or opened.
    var leftAt: Date?

    /// Left behind with nothing in flight that this phone still owes or is
    /// owed: no running turn, approval, replay, or message that could still
    /// reach the computer.
    var canRelease: Bool {
        leftAt != nil && !isCreating && !busy && !handoffSending && !resyncing && !replaying
            && pendingPermissions.isEmpty && outbox.isEmpty
            && (undelivered.isEmpty || !live)
    }

    /// True while the attach replay is still landing.
    var replaying: Bool { replayingTo != nil }

    /// Returns once the replay has caught up, or after `seconds` at most.
    func untilReplayed(atMost seconds: Double) async {
        guard replaying else { return }
        let id = UUID()
        await withCheckedContinuation { continuation in
            replayWaiters[id] = continuation
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .seconds(seconds))
                self?.replayWaiters.removeValue(forKey: id)?.resume()
            }
        }
    }

    private func releaseReplayWaiters() {
        let waiters = replayWaiters.values
        replayWaiters.removeAll()
        for waiter in waiters { waiter.resume() }
    }

    /// Brings the transcript up to the snapshot's settled-turn ring: every
    /// turn not shown yet gets its prompt and outcome, then the running and
    /// queued turns their prompts. Rows already on screen are left alone, so
    /// this both seeds an empty transcript and fills a gap in a live one.
    private func merge(_ snapshot: Snapshot) {
        for settled in snapshot.settledTurns ?? [] where !settledTurnIds.contains(settled.turnId) {
            settledTurnIds.insert(settled.turnId)
            // Taken back while queued: it never ran, and leaves no trace.
            if Self.takenBack(settled.error) {
                knownTurnIds.insert(settled.turnId)
                items.removeAll { $0.turnId == settled.turnId }
                continue
            }
            if let change = settled.handoff, !knownTurnIds.contains(settled.turnId) {
                append(divider(change), at: nil)
            }
            showPrompt(settled.input, turnId: settled.turnId)
            for steered in settled.steered ?? [] {
                showPrompt(steered.input, turnId: steered.turnId, delivery: .steered)
            }
            // Dropped from the queue as the session ended: it never ran.
            if settled.error?.code == Self.queueCanceled {
                setDelivery(.failed, turnId: settled.turnId)
                continue
            }
            if settled.outcome == "completed", let result = settled.result {
                if settled.turnId == activeTurnId {
                    settleAssistant(with: result.text)
                } else if !result.text.isEmpty {
                    append(.assistant(result.text), at: nil)
                }
                append(
                    .turnEnd(stopReason: result.stopReason, outputTokens: result.usage?.outputTokens, elapsed: nil, media: result.media?.items ?? []),
                    at: nil
                )
                if result.stopReason == "limit" {
                    append(
                        .notice(
                            level: "warning",
                            message: result.stopDetail ?? "Stopped: the agent hit a limit before finishing.",
                            continuable: result.stopContinuable == true
                        ),
                        at: nil
                    )
                }
            } else if let error = settled.error {
                append(.notice(level: "error", message: error.message), at: nil)
            }
        }
        if let active = snapshot.activeTurnId {
            showPrompt(snapshot.activeTurnInput, turnId: active)
            for steered in snapshot.activeTurnSteers ?? [] {
                showPrompt(steered.input, turnId: steered.turnId, delivery: .steered)
            }
        }
        for queued in snapshot.queuedTurns ?? [] {
            showPrompt(queued.input, turnId: queued.turnId, delivery: .queued)
        }
    }

    /// Prompts the snapshot still holds in the queue read as queued, and
    /// the rest as sent: the running one, and any that ran while this phone
    /// wasn't looking. Whatever this phone last thought.
    private func markQueued(_ snapshot: Snapshot) {
        let queued = Set((snapshot.queuedTurns ?? []).map(\.turnId))
        for turnId in queued {
            setDelivery(.queued, turnId: turnId)
        }
        for index in items.indices where items[index].delivery == .queued {
            if let turnId = items[index].turnId, !queued.contains(turnId) { items[index].delivery = .sent }
        }
        if let active = snapshot.activeTurnId { setDelivery(.sent, turnId: active) }
    }

    private func startReplay(to snapshot: Snapshot) {
        replayingTo = snapshot
        for settled in snapshot.settledTurns ?? [] {
            if let input = settled.input { replayedInputs[settled.turnId] = input }
            for steered in settled.steered ?? [] {
                if let input = steered.input { replayedInputs[steered.turnId] = input }
            }
        }
        if let active = snapshot.activeTurnId, let input = snapshot.activeTurnInput {
            replayedInputs[active] = input
        }
        for steered in snapshot.activeTurnSteers ?? [] {
            if let input = steered.input { replayedInputs[steered.turnId] = input }
        }
        if lastSeq >= snapshot.seq { finishReplay() }
    }

    /// The replay reached the snapshot: what the stream doesn't carry comes
    /// from it, and queued turns get their prompts after the history.
    private func finishReplay() {
        flushPendingDeltas()
        guard let snapshot = replayingTo else { return }
        replayingTo = nil
        replayedInputs.removeAll()
        // Turns the replay never mentioned: before its window, or carried
        // over from before the computer stopped the agent and brought it back.
        let unseen = (snapshot.settledTurns ?? []).contains {
            !knownTurnIds.contains($0.turnId) && !settledTurnIds.contains($0.turnId) && !Self.takenBack($0.error)
        }
        if replayedFrom > 0 || unseen { showEarlierTurns(snapshot) }
        if let model = snapshot.model { self.model = model }
        if let mode = snapshot.permissionMode { permissionMode = mode }
        if let usage = snapshot.usage { mergeUsage(usage) }
        live = snapshot.live
        adoptActiveTurn(snapshot)
        for queued in snapshot.queuedTurns ?? [] {
            showPrompt(queued.input, turnId: queued.turnId, delivery: .queued)
        }
        markQueued(snapshot)
        releaseReplayWaiters()
    }

    /// The replay began mid-thread: turns settled before its window get
    /// their prompt and outcome from the snapshot, as merge() shows them,
    /// above a marker where the full detail starts.
    private func showEarlierTurns(_ snapshot: Snapshot) {
        var earlier: [ChatItem] = []
        for settled in snapshot.settledTurns ?? []
        where !knownTurnIds.contains(settled.turnId) && !settledTurnIds.contains(settled.turnId) {
            knownTurnIds.insert(settled.turnId)
            settledTurnIds.insert(settled.turnId)
            if Self.takenBack(settled.error) { continue }
            let dropped = settled.error?.code == Self.queueCanceled
            if let change = settled.handoff {
                earlier.append(ChatItem(id: newId(), content: divider(change)))
            }
            if let text = settled.input?.text, !text.isEmpty {
                var item = ChatItem(id: newId(), content: .user(text))
                item.turnId = settled.turnId
                if dropped { item.delivery = .failed }
                earlier.append(item)
            }
            for steered in settled.steered ?? [] {
                knownTurnIds.insert(steered.turnId)
                if let text = steered.input?.text, !text.isEmpty {
                    var item = ChatItem(id: newId(), content: .user(text))
                    item.turnId = steered.turnId
                    item.delivery = .steered
                    earlier.append(item)
                }
            }
            if dropped { continue }
            if settled.outcome == "completed", let result = settled.result {
                if !result.text.isEmpty {
                    earlier.append(ChatItem(id: newId(), content: .assistant(result.text)))
                }
                earlier.append(ChatItem(
                    id: newId(),
                    content: .turnEnd(stopReason: result.stopReason, outputTokens: result.usage?.outputTokens, elapsed: nil, media: result.media?.items ?? [])
                ))
            } else if let error = settled.error {
                earlier.append(ChatItem(id: newId(), content: .notice(level: "error", message: error.message)))
            }
        }
        guard !earlier.isEmpty else { return }
        earlier.append(ChatItem(id: newId(), content: .notice(level: "gap", message: "Earlier tool activity isn’t shown")))
        items.insert(contentsOf: earlier, at: 0)
        rebuildItemIndex()
        for item in earlier {
            if case .user(let text) = item.content {
                firstPromptTitle = text.split(separator: "\n").first.map(String.init) ?? text
                break
            }
        }
        if !hasAssistantReply {
            hasAssistantReply = earlier.contains { if case .assistant = $0.content { return true } else { return false } }
        }
        hasContent = true
        streamTick &+= 1
    }

    private func showPrompt(_ input: QueuedTurn.UserInputText?, turnId: String, delivery: ChatItem.Delivery = .sent) {
        guard knownTurnIds.insert(turnId).inserted else { return }
        guard let text = input?.text, !text.isEmpty else { return }
        var item = ChatItem(id: newId(), content: .user(text))
        item.turnId = turnId
        item.delivery = delivery
        appendItem(item)
    }

    // MARK: - inbound

    func prepareForReattach() {
        resyncing = true
    }

    func finishResync(error: Error) {
        resyncing = false
        append(.notice(level: "error", message: "Couldn’t sync thread. \(friendly(error))"))
    }

    func receive(_ frame: EventFrame) {
        guard !resyncing, frame.seq > lastSeq else { return }
        let expectedStart = frame.firstSeq ?? frame.seq
        if expectedStart > lastSeq + 1, resyncAttempts < 3, let connection {
            // A hole in the stream. Ask for a replay from the last frame
            // applied; frames arriving meanwhile come again with it.
            resyncing = true
            resyncAttempts += 1
            connection.resync(self)
            return
        }
        if expectedStart == lastSeq + 1 { resyncAttempts = 0 }
        lastSeq = frame.seq
        apply(frame.event, input: frame.input)
        if let target = replayingTo, lastSeq >= target.seq { finishReplay() }
    }

    /// Applies a server-coalesced batch (`t: "evts"`) in a single MainActor pass.
    func receiveBatch(_ frames: [EventFrame]) {
        for frame in frames {
            if resyncing { return }
            receive(frame)
        }
    }

    func apply(snapshot: Snapshot, replay: String) {
        flushPendingDeltas()
        resyncing = false
        lostContact = false
        live = snapshot.live
        adoptProvider(snapshot.provider)
        model = snapshot.model ?? model
        permissionMode = snapshot.permissionMode ?? permissionMode
        if let usage = snapshot.usage { mergeUsage(usage) }
        effortSupported = snapshot.capabilities?.reasoningControls != "none"
        permissionModesSupported = snapshot.capabilities?.permissionModes != "none"
        modelChangeSupported = snapshot.capabilities?.midSessionModelChange != "none"
        permissionSnapshotSeq = snapshot.seq
        adoptPermissions(snapshot)
        if replayingTo != nil {
            // Reattached while an earlier replay was still landing.
            replayedInputs.removeAll()
            replayingTo = nil
        }
        if replay == "cursor" && snapshot.seq > lastSeq {
            // Walk the missed frames cleanly before adopting the snapshot's
            // active turn so replayed completions can't clobber a newer turn.
            startReplay(to: snapshot)
        } else if replay == "snapshot" {
            // The server's replay buffer no longer reaches back to where this
            // transcript stopped: take its read model instead.
            let missed = snapshot.seq != lastSeq
            lastSeq = snapshot.seq
            if missed {
                let hadSettled = settledTurnIds.count
                closeRunningTools()
                // A completion can fall outside replay. The server rechecks readiness.
                backgroundAgents.removeAll()
                streamingReasoningId = nil
                openReasoningId = nil
                if !items.isEmpty {
                    append(.notice(level: "gap", message: "Caught up after a break — tool activity in between isn’t shown"))
                }
                merge(snapshot)
                markQueued(snapshot)
                if snapshot.activeTurnId != activeTurnId || settledTurnIds.count != hadSettled {
                    commitStreamingAssistant(keepStreamingId: false)
                    streamingMessageId = nil
                    lastFinishedMessageId = nil
                    checklistItemId = nil
                    subagentRows.removeAll()
                    unmappedTaskItemIds.removeAll()
                }
            }
            adoptActiveTurn(snapshot, takeStart: true)
        } else {
            adoptActiveTurn(snapshot, takeStart: false)
        }
        if replayingTo == nil { releaseReplayWaiters() }
        if !outbox.isEmpty {
            Task { await flushOutbox() }
        }
    }

    func markEnded() {
        flushPendingDeltas()
        commitStreamingAssistant(keepStreamingId: false)
        live = false
        activeTurnId = nil
        setBusy(false)
        expireAllPendingPermissions()
        closeRunningTools()
        failOutbox()
    }

    func markLost() {
        flushPendingDeltas()
        commitStreamingAssistant(keepStreamingId: false)
        lostContact = true
        live = false
        resyncing = false
        replayingTo = nil
        replayedInputs.removeAll()
        releaseReplayWaiters()
        activeTurnId = nil
        setBusy(false)
        expireAllPendingPermissions()
        closeRunningTools()
        failOutbox()
    }

    /// `input` is the prompt a turn.started frame carries, if any.
    private func apply(_ event: AgentEvent, input: QueuedTurn.UserInputText? = nil) {
        // Buffered streaming deltas land ahead of any event of a different kind
        // so transcript ordering matches the wire stream exactly.
        switch event.kind {
        case .messageDelta:
            if !pendingReasoning.isEmpty || !pendingToolOutputs.isEmpty { flushPendingDeltas() }
        case .reasoningDelta:
            if !pendingText.isEmpty || !pendingToolOutputs.isEmpty { flushPendingDeltas() }
        case .toolOutput:
            if !pendingText.isEmpty || !pendingReasoning.isEmpty { flushPendingDeltas() }
        default:
            flushPendingDeltas()
        }
        let now = event.at ?? Date()
        // Mid-replay, a turn's prompt goes in at its first event: its start,
        // or whatever comes first of the turn the window cuts into, or the
        // outcome of one that settled without starting (cancelled queued).
        let replaying = replayingTo != nil
        var turnId = event.turnId
        if case .turnCompleted(let result) = event.kind { turnId = turnId ?? result.turnId }
        if replaying, let turnId {
            showPrompt(replayedInputs[turnId] ?? input, turnId: turnId)
        }
        if let subagentId = event.subagentId, applySubagent(event, subagentId: subagentId) { return }
        switch event.kind {
        case .sessionStarted(let model, let mode):
            if let model { self.model = model }
            if let mode = mode.flatMap({ AgentEvent.permissionMode($0, provider: provider) }) { permissionMode = mode }
        case .sessionEnded:
            commitStreamingAssistant(keepStreamingId: false)
            live = false
            activeTurnId = nil
            setBusy(false)
            if lastSeq > permissionSnapshotSeq {
                expireAllPendingPermissions()
            }
            closeRunningTools()
            failOutbox()
        case .sessionError(let error):
            append(.notice(level: "error", message: error.message), at: now)
        case .turnStarted:
            activeTurnId = event.turnId
            // A turn issued from another device shows its prompt from the
            // frame (prompts this phone sent are known already). Without
            // one, a later snapshot mustn't slot it in after its reply.
            if let turnId = event.turnId {
                showPrompt(input, turnId: turnId)
                setDelivery(.sent, turnId: turnId)
            }
            turnStartedAt = now
            // Replayed turns don't blink the working row: busy comes from
            // the snapshot once the replay is through.
            if !replaying { setBusy(true) }
            keyedNoticeIds.removeAll()
            commitStreamingAssistant(keepStreamingId: false)
            streamingMessageId = nil
            streamingReasoningId = nil
            openReasoningId = nil
            lastFinishedMessageId = nil
            checklistItemId = nil
        case .turnCompleted(let result):
            settledTurnIds.insert(result.turnId)
            if activeTurnId == nil || activeTurnId == result.turnId {
                activeTurnId = nil
                if !replaying { setBusy(false) }
            }
            closeRunningTools()
            openReasoningId = nil
            if let usage = result.usage { mergeUsage(usage) }
            // The result repeats the turn's last message: it lands only
            // when nothing of the reply reached the transcript.
            if streamingMessageId != nil || lastFinishedMessageId == nil {
                finishAssistant(with: result.text)
            }
            append(
                .turnEnd(
                    stopReason: result.stopReason,
                    outputTokens: result.usage?.outputTokens,
                    elapsed: turnStartedAt.map { now.timeIntervalSince($0) },
                    media: result.media?.items ?? []
                ),
                at: event.at
            )
            if result.stopReason == "limit" {
                append(
                    .notice(
                        level: "warning",
                        message: result.stopDetail ?? "Stopped: the agent hit a limit before finishing.",
                        continuable: result.stopContinuable == true
                    ),
                    at: now
                )
            }
            turnStartedAt = nil
        case .turnQueued:
            if let turnId = event.turnId { setDelivery(.queued, turnId: turnId) }
        case .turnSteered:
            // It joins the running turn where the agent took it: what comes
            // next answers it. Steered from another device, its prompt comes
            // with the frame. The running turn settles for both.
            guard let turnId = event.turnId else { break }
            commitStreamingAssistant()
            showPrompt(input, turnId: turnId)
            if let index = items.lastIndex(where: { $0.turnId == turnId }) {
                var item = items.remove(at: index)
                item.delivery = .steered
                item.at = now
                items.append(item)
                rebuildItemIndex()
                streamTick &+= 1
            }
        case .turnFailed(let error):
            if let turnId = event.turnId { settledTurnIds.insert(turnId) }
            // A queued follow-up taken back (here or on another device) goes;
            // one dropped as the session ended stays, not delivered. Neither
            // ran, and the running turn goes on. The session's own notice
            // explains an ending.
            if error.code == Self.queueCanceled {
                if let turnId = event.turnId {
                    if Self.takenBack(error) {
                        items.removeAll { $0.turnId == turnId }
                        undelivered[turnId] = nil
                    } else {
                        setDelivery(.failed, turnId: turnId)
                    }
                }
                break
            }
            // Another turn's failure leaves the running one alone.
            if let turnId = event.turnId, let activeTurnId, turnId != activeTurnId {
                append(.notice(level: "error", message: error.message), at: now)
                break
            }
            activeTurnId = nil
            turnStartedAt = nil
            if !replaying { setBusy(false) }
            closeRunningTools()
            commitStreamingAssistant(keepStreamingId: false)
            streamingMessageId = nil
            streamingReasoningId = nil
            openReasoningId = nil
            append(.notice(level: "error", message: error.message), at: now)
        case .messageDelta(let text):
            streamingReasoningId = nil
            pendingText += text
            if !replaying { scheduleFlush() }
        case .messageCompleted(let text):
            finishAssistant(with: text)
        case .reasoningDelta(let text):
            pendingReasoning += text
            if !replaying { scheduleFlush() }
        case .reasoningCompleted(let text):
            finishReasoning(with: text)
        case .checklistUpdated(let list):
            if let id = checklistItemId, let index = index(of: id) {
                items[index].content = .checklist(list)
            } else {
                let item = ChatItem(id: newId(), content: .checklist(list), at: now)
                checklistItemId = item.id
                appendItem(item)
            }
        case .toolStarted(let tool):
            if Self.checklistTools.contains(tool.name.lowercased()) { break }
            let item = ChatItem(
                id: newId(),
                content: .tool(ToolCall(name: tool.name, kind: tool.kind, detail: tool.detail, isQuery: tool.isQuery)),
                at: now
            )
            toolItemIds[tool.id] = item.id
            if tool.kind == "task" { unmappedTaskItemIds.append(item.id) }
            appendItem(item)
        case .toolOutput(let toolId, let chunk):
            if toolItemIds[toolId] != nil {
                if pendingToolOutputs[toolId] == nil {
                    pendingToolOutputOrder.append(toolId)
                    pendingToolOutputs[toolId] = chunk
                } else {
                    pendingToolOutputs[toolId, default: ""] += chunk
                }
                if !replaying { scheduleFlush() }
            }
        case .toolCompleted(let toolId, let outcome):
            if let itemId = toolItemIds.removeValue(forKey: toolId) {
                unmappedTaskItemIds.removeAll { $0 == itemId }
                updateTool(itemId) { $0.outcome = outcome }
            }
        case .fileChanged(let changes):
            append(.files(changes), at: now)
        case .permissionRequested(let request):
            openRequests[request.id] = request
            // Replayed approvals were answered long ago; the snapshot holds
            // the ones still open.
            if lastSeq > permissionSnapshotSeq, !pendingPermissions.contains(where: { $0.id == request.id }) {
                pendingPermissions.append(request)
            }
        case .permissionResolved(let requestId, let behavior, let scope, let answers):
            if let request = openRequests.removeValue(forKey: requestId) {
                recordPermission(
                    request,
                    behavior: behavior ?? "canceled",
                    scope: scope,
                    reason: nil,
                    answers: answers,
                    at: now
                )
            }
            if lastSeq > permissionSnapshotSeq { removePermission(requestId) }
        case .subagentStarted(let info):
            if info.background == true { backgroundAgents.insert(info.id) }
            // Announced again (Claude's task_started): already placed.
            guard subagentRows[info.id] == nil else { break }
            // A subagent runs inside the tool call that launched it; that
            // row tells its story. Claude's subagent id is that call's id;
            // Codex and opencode announce a thread id right after the call
            // starts. One with no call gets a row of its own.
            if let itemId = toolItemIds[info.id] ?? claimRunningTaskItemId() {
                unmappedTaskItemIds.removeAll { $0 == itemId }
                subagentRows[info.id] = SubagentRow(itemId: itemId, own: true, made: false)
            } else {
                let call = ToolCall(name: info.name ?? "Subagent", kind: "task", detail: info.task, isQuery: false)
                let item = ChatItem(id: newId(), content: .tool(call), at: now)
                // Under the subagent's id, so the turn's end closes it too.
                toolItemIds[info.id] = item.id
                subagentRows[info.id] = SubagentRow(itemId: item.id, own: true, made: true)
                appendItem(item)
            }
        case .subagentCompleted(let info, let summary, let outcome):
            backgroundAgents.remove(info.id)
            if let row = subagentRows[info.id] {
                // A nested subagent's report isn't its parent's summary.
                guard row.own else { break }
                // A background agent completes twice: when its launching
                // call returns, and when it's done. The later report wins.
                if let summary, !summary.isEmpty {
                    updateTool(row.itemId) { call in
                        call.output = summary
                        call.droppedCount = 0
                    }
                }
                if row.made, toolItemIds.removeValue(forKey: info.id) != nil {
                    updateTool(row.itemId) { $0.outcome = outcome }
                }
            } else {
                // A Codex agent's outcome can be reported again with its summary.
                guard finishedSubagents.insert(info.id).inserted else { break }
                let label = "Subagent\(info.name.map { " \($0)" } ?? "") finished"
                let text = summary.flatMap { $0.isEmpty ? nil : "\(label): \($0)" } ?? label
                append(.notice(level: "info", message: text), at: now)
            }
        case .modelChanged(let model):
            self.model = model
        case .modeChanged(let mode):
            if let mode = AgentEvent.permissionMode(mode, provider: provider) { permissionMode = mode }
        case .effortChanged(let effort):
            self.effort = effort.isEmpty ? nil : effort
        case .notice(let level, let message, let key, let change):
            if let change {
                append(divider(change), at: now)
                // Replaying history already has the latest agent's settings from
                // the attach snapshot. Don't point its composer at an older agent.
                if !replaying {
                    adoptProvider(change.to)
                    model = change.model ?? model
                    permissionMode = change.permissionMode ?? permissionMode
                    effortSupported = change.capabilities?.reasoningControls != "none"
                    permissionModesSupported = change.capabilities?.permissionModes != "none"
                    modelChangeSupported = change.capabilities?.midSessionModelChange != "none"
                } else {
                    backgroundAgents.removeAll()
                    model = replayingTo?.model
                    usage = replayingTo?.usage
                }
            } else if let key, let id = keyedNoticeIds[key], let index = index(of: id) {
                items[index].content = .notice(level: level, message: message)
                items[index].at = now
            } else {
                append(.notice(level: level, message: message), at: now)
                if let key, let id = items.last?.id { keyedNoticeIds[key] = id }
            }
        case .usageUpdated(let delta):
            mergeUsage(delta)
        case .unhandled:
            break
        }
    }

    /// An event from inside a subagent. Its tools fold into the row of the
    /// tool call that launched it, as one line each; its messages, thinking
    /// and plan are its own and never reach the main transcript, where they
    /// would read as the main agent's. Returns false for what the main
    /// transcript should still handle: anything of a subagent without a
    /// row, and lifecycle events of top-level ones.
    private func applySubagent(_ event: AgentEvent, subagentId: String) -> Bool {
        let itemId = subagentRows[subagentId]?.itemId
        switch event.kind {
        case .messageDelta, .messageCompleted, .reasoningDelta, .reasoningCompleted, .checklistUpdated:
            return itemId != nil
        case .toolStarted(let tool):
            guard let itemId else { return false }
            let action = Workgroups.entryAction(
                kind: tool.kind,
                name: tool.name,
                detail: tool.detail,
                isQuery: tool.isQuery,
                running: false
            )
            let detail = tool.detail?.replacingOccurrences(of: "\n", with: " ") ?? ""
            updateTool(itemId) { $0.steps.append(detail.isEmpty ? action : "\(action) \(detail)") }
            return true
        case .toolOutput, .toolCompleted, .fileChanged:
            return itemId != nil
        case .subagentStarted(let info):
            // A nested subagent folds into the same row as its parent.
            guard let itemId else { return false }
            if subagentRows[info.id] == nil {
                subagentRows[info.id] = SubagentRow(itemId: itemId, own: false, made: false)
            }
            return true
        case .subagentCompleted:
            return itemId != nil
        default:
            return false
        }
    }

    /// The next unmapped running agent call: Codex and opencode announce the
    /// subagent a task tool launched under a separate thread id.
    private func claimRunningTaskItemId() -> String? {
        while !unmappedTaskItemIds.isEmpty {
            let id = unmappedTaskItemIds.removeFirst()
            if let index = index(of: id),
               case .tool(let call) = items[index].content,
               call.running {
                return id
            }
        }
        return nil
    }

    /// Takes the running turn from a snapshot, with its start when the
    /// event stream didn't carry it, so the working timer counts from the
    /// turn's real start rather than from when this phone looked. Without
    /// `takeStart` (a cursor reattach) the frames replayed behind the
    /// snapshot still walk the turns forward, and a turn that ended in
    /// between needs its own start for its duration: only a start missing
    /// for the same turn is filled in.
    private func adoptActiveTurn(_ snapshot: Snapshot, takeStart: Bool = true) {
        let sameTurn = snapshot.activeTurnId == activeTurnId
        if takeStart ? (!sameTurn || turnStartedAt == nil) : (sameTurn && turnStartedAt == nil) {
            turnStartedAt = snapshot.activeTurnStartedAt.map { Date(timeIntervalSince1970: $0 / 1000) }
        }
        activeTurnId = snapshot.activeTurnId
        if snapshot.activeTurnId != nil, takeStart || sameTurn, let turnStartedAt { busySince = turnStartedAt }
        setBusy(snapshot.activeTurnId != nil)
    }

    // MARK: - outbound

    private struct Outgoing {
        let turnId: String
        let provider: String
        let text: String
        let attachments: [String]
        let effort: String?
        let clearEffort: Bool
    }

    private struct PromptParams: Encodable {
        let sessionId: String
        let turnId: String
        let input: WireUserInput
        var options: WireTurnOptions?
        var expectedProvider: String?
        var from: String?
        var provider: String?
        var model: String?
    }

    /// If the socket dropped before the acknowledgment, retry the same turn id.
    private var unconfirmedHandoff: Outgoing?

    /// Sends a turn. `attachments` are paths on the server machine (uploads
    /// land there first), forwarded as structured file parts. Without a
    /// connection the turn waits in the outbox and goes out after the next
    /// reattach — the server dedupes on the turn id, so a resend is safe.
    @discardableResult
    func send(_ text: String, attachments: [String] = []) async -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !handoffSending, !trimmed.isEmpty || !attachments.isEmpty else { return false }
        let effort = composerEffortSupported ? composerEffort : nil
        let clearEffort = selection == nil && effortSupported && effort == nil && effortResetPending
        if clearEffort { effortResetPending = false }
        let retry = unconfirmedHandoff.flatMap { pending in
            pending.provider == composerProvider && pending.text == trimmed && pending.attachments == attachments
                ? pending.turnId : nil
        }
        if let retry, knownTurnIds.contains(retry) {
            unconfirmedHandoff = nil
            return true
        }
        let outgoing = Outgoing(
            turnId: retry ?? UUID().uuidString,
            provider: composerProvider,
            text: trimmed,
            attachments: attachments,
            effort: effort,
            clearEffort: clearEffort
        )
        if let selection {
            return await sendHandoff(outgoing, target: selection)
        }
        unconfirmedHandoff = nil
        await enqueue(outgoing)
        return true
    }

    /// A switch is never queued as a regular prompt. The new agent's turn.started
    /// supplies the user row, immediately after the divider, on every device.
    private func sendHandoff(_ outgoing: Outgoing, target: Selection) async -> Bool {
        guard let connection, handoffBlocker == nil else { return false }
        handoffSending = true
        defer { handoffSending = false }
        var params = promptParams(outgoing)
        params.from = provider
        params.provider = target.provider
        params.model = target.model
        do {
            _ = try await connection.perform("session.handoff", params, as: PromptResult.self, timeout: 90)
            unconfirmedHandoff = nil
            // The reply can precede the event batch containing the divider.
            if handoffProvider == target.provider, provider == params.from { adoptProvider(target.provider) }
            return true
        } catch {
            if knownTurnIds.contains(outgoing.turnId) {
                unconfirmedHandoff = nil
                return true
            }
            unconfirmedHandoff = error is WireError ? nil : outgoing
            Haptics.failure()
            append(.notice(level: "error", message: friendly(error)))
            return false
        }
    }

    /// Tells the agent to keep going after a continuable limit stop.
    func continueAfterLimit() async {
        await send("Continue")
    }

    /// True when a message that didn't go out can be sent again from here.
    func canRetry(turnId: String?) -> Bool {
        guard let turnId, undelivered[turnId] != nil else { return false }
        return live && !connectionStatus.needsUser
    }

    /// Sends an undelivered message again, as a new turn at the end of the
    /// thread: a fresh turn id, so the server can't dedupe it away.
    func retry(turnId: String) async {
        guard canRetry(turnId: turnId), let failed = undelivered.removeValue(forKey: turnId) else { return }
        items.removeAll { $0.turnId == turnId }
        let again = Outgoing(
            turnId: UUID().uuidString,
            provider: provider,
            text: failed.text,
            attachments: failed.attachments,
            effort: failed.effort,
            clearEffort: failed.clearEffort
        )
        await enqueue(again)
    }

    /// Cancels a message waiting in the local outbox before it is sent.
    func cancelWaiting(turnId: String) {
        guard !sending.contains(turnId) else { return }
        outbox.removeAll { $0.turnId == turnId }
        undelivered.removeValue(forKey: turnId)
        items.removeAll { $0.turnId == turnId }
        knownTurnIds.remove(turnId)
    }

    /// The connection can't recover by itself: nothing waiting will go out.
    func failUndelivered() {
        failOutbox()
    }

    private func enqueue(_ outgoing: Outgoing) async {
        flushPendingDeltas()
        let names = outgoing.attachments.map(QueuedTurn.UserInputText.attachmentLine)
        let shown = ([outgoing.text] + names).filter { !$0.isEmpty }.joined(separator: "\n")
        var item = ChatItem(id: newId(), content: .user(shown), at: Date())
        item.turnId = outgoing.turnId
        appendItem(item)
        knownTurnIds.insert(outgoing.turnId)
        outbox.append(outgoing)
        await deliver(outgoing)
    }

    private func promptParams(_ outgoing: Outgoing) -> PromptParams {
        let input = WireUserInput.make(text: outgoing.text, attachments: outgoing.attachments)
        let options: WireTurnOptions? = if outgoing.clearEffort {
            WireTurnOptions(reasoningEffort: nil, clearReasoningEffort: true)
        } else if let effort = outgoing.effort {
            WireTurnOptions(reasoningEffort: effort)
        } else {
            nil
        }
        return PromptParams(
            sessionId: sessionId,
            turnId: outgoing.turnId,
            input: input,
            options: options
        )
    }

    private func deliver(_ outgoing: Outgoing) async {
        guard !sending.contains(outgoing.turnId) else { return }
        guard !isCreating else {
            setDelivery(.waiting, turnId: outgoing.turnId)
            return
        }
        guard let connection, connection.status == .connected else {
            if connection?.status.needsUser ?? true {
                outbox.removeAll { $0.turnId == outgoing.turnId }
                undelivered[outgoing.turnId] = outgoing
                setDelivery(.failed, turnId: outgoing.turnId)
            } else {
                setDelivery(.waiting, turnId: outgoing.turnId)
            }
            return
        }
        sending.insert(outgoing.turnId)
        defer { sending.remove(outgoing.turnId) }
        // A resend after a reconnect mustn't make a queued turn look started.
        if delivery(of: outgoing.turnId) != .queued { setDelivery(.sent, turnId: outgoing.turnId) }
        setBusy(true)
        var params = promptParams(outgoing)
        if canHandoff { params.expectedProvider = outgoing.provider }
        do {
            _ = try await connection.perform("prompt", params, as: PromptResult.self)
            outbox.removeAll { $0.turnId == outgoing.turnId }
        } catch let error as WireError {
            // The server said no: resending the same turn won't change that.
            outbox.removeAll { $0.turnId == outgoing.turnId }
            undelivered[outgoing.turnId] = outgoing
            setDelivery(.failed, turnId: outgoing.turnId)
            if activeTurnId == nil { setBusy(false) }
            append(.notice(level: "error", message: friendly(error)))
        } catch {
            if connection.status.needsUser || !outbox.contains(where: { $0.turnId == outgoing.turnId }) {
                // The connection settled meanwhile (revoked, blocked) and
                // already took it out of the outbox: it won't go out.
                outbox.removeAll { $0.turnId == outgoing.turnId }
                undelivered[outgoing.turnId] = outgoing
                setDelivery(.failed, turnId: outgoing.turnId)
            } else {
                // The link dropped mid-send; it stays in the outbox.
                setDelivery(.waiting, turnId: outgoing.turnId)
            }
            if activeTurnId == nil { setBusy(false) }
        }
    }

    private func flushOutbox() async {
        for outgoing in outbox {
            await deliver(outgoing)
        }
    }

    private func failOutbox() {
        for outgoing in outbox {
            undelivered[outgoing.turnId] = outgoing
            setDelivery(.failed, turnId: outgoing.turnId)
        }
        outbox.removeAll()
    }

    private func delivery(of turnId: String) -> ChatItem.Delivery? {
        items.last { $0.turnId == turnId }?.delivery
    }

    private func setDelivery(_ delivery: ChatItem.Delivery, turnId: String) {
        guard
            let index = items.lastIndex(where: { $0.turnId == turnId }),
            items[index].delivery != delivery
        else { return }
        items[index].delivery = delivery
    }

    func notePermissionMode(_ mode: String) {
        permissionMode = mode
    }

    /// Takes back a follow-up still waiting behind the running turn. The
    /// turn.failed that confirms it takes its bubble away; a turn that
    /// started meanwhile simply runs.
    func cancelQueued(turnId: String) async {
        struct Params: Encodable {
            let sessionId: String
            let turnId: String
        }
        struct Canceled: Decodable {
            let canceled: Bool
        }
        do {
            guard let connection else { throw KleinClient.ClientError.closed }
            _ = try await connection.perform(
                "cancelQueued",
                Params(sessionId: sessionId, turnId: turnId),
                as: Canceled.self
            )
        } catch {
            Haptics.failure()
            append(.notice(level: "error", message: "Couldn’t cancel the message. \(friendly(error))"))
        }
    }

    /// Sends a follow-up waiting behind the running turn now. An agent that
    /// takes input mid-turn reads it at its next step (turn.steered moves
    /// its bubble there); others stop the turn and run it next.
    func steerQueued(turnId: String) async {
        struct Params: Encodable {
            let sessionId: String
            let turnId: String
        }
        struct Steered: Decodable {
            let steered: Bool
        }
        do {
            guard let connection else { throw KleinClient.ClientError.closed }
            _ = try await connection.perform(
                "steer",
                Params(sessionId: sessionId, turnId: turnId),
                as: Steered.self
            )
        } catch {
            Haptics.failure()
            append(.notice(level: "error", message: "Couldn’t steer with the message. \(friendly(error))"))
        }
    }

    var uploadLimit: Int { connection?.uploadLimit ?? Wire.defaultUploadLimit }

    var sendsLinkedFiles: Bool { connection?.sendsLinkedFiles ?? false }

    /// A file on the computer that a reply of this thread links to.
    func downloadLinked(_ link: String) async throws -> URL {
        guard let connection else { throw KleinClient.ClientError.closed }
        return try await connection.downloadLinked(sessionId: sessionId, link: link)
    }

    /// The file behind media of this thread, in the phone's temporary folder.
    func downloadMedia(id: String) async throws -> (file: URL, mime: String?) {
        guard let connection else { throw KleinClient.ClientError.closed }
        return try await connection.downloadMedia(sessionId: sessionId, id: id)
    }

    func uploadAttachment(name: String, data: Data) async throws -> String {
        guard let connection else { throw KleinClient.ClientError.closed }
        return try await connection.upload(name: name, data: data)
    }

    func availableModels() async -> [ModelInfo] {
        if let handoffProvider { return await connection?.discoverModels(provider: handoffProvider) ?? [] }
        if isCreating { return await connection?.discoverModels(provider: provider) ?? [] }
        return await connection?.models(for: sessionId, provider: provider) ?? []
    }

    func setPermissionMode(_ mode: String) async {
        guard !isCreating else { return }
        struct Params: Encodable {
            let sessionId: String
            let mode: String
        }
        do {
            guard let connection else { throw KleinClient.ClientError.closed }
            _ = try await connection.perform(
                "setPermissionMode",
                Params(sessionId: sessionId, mode: mode),
                as: EmptyResult.self
            )
            permissionMode = mode
        } catch {
            Haptics.failure()
            append(.notice(level: "error", message: friendly(error)))
        }
    }

    func setModel(_ newModel: String) async {
        guard !handoffSending, !isCreating else { return }
        if selection != nil {
            selection?.model = newModel
            return
        }
        let previous = provider
        struct Params: Encodable {
            let sessionId: String
            let model: String
        }
        do {
            guard let connection else { throw KleinClient.ClientError.closed }
            _ = try await connection.perform(
                "setModel",
                Params(sessionId: sessionId, model: newModel),
                as: EmptyResult.self
            )
            if provider == previous { model = newModel }
        } catch {
            Haptics.failure()
            append(.notice(level: "error", message: friendly(error)))
        }
    }

    func interrupt() async {
        if isCreating {
            cancelAfterCreate = true
            return
        }
        struct Params: Encodable {
            let sessionId: String
        }
        do {
            guard let connection else { throw KleinClient.ClientError.closed }
            _ = try await connection.perform("interrupt", Params(sessionId: sessionId), as: EmptyResult.self)
        } catch {
            Haptics.failure()
            append(.notice(level: "error", message: "Couldn’t stop the agent. \(friendly(error))"))
        }
    }

    private func adoptPermissions(_ snapshot: Snapshot) {
        pendingPermissions = snapshot.live ? snapshot.pendingPermissions ?? [] : []
        for request in pendingPermissions {
            openRequests[request.id] = request
        }
        let pendingIds = Set(pendingPermissions.map(\.id))
        permissionErrors = permissionErrors.filter { pendingIds.contains($0.key) }
    }

    private func removePermission(_ requestId: String) {
        pendingPermissions.removeAll { $0.id == requestId }
        permissionErrors.removeValue(forKey: requestId)
    }

    private func expireAllPendingPermissions() {
        let pending = pendingPermissions
        pendingPermissions = []
        permissionErrors.removeAll()
        for request in pending {
            if openRequests.removeValue(forKey: request.id) != nil {
                recordPermission(request, behavior: "canceled", scope: nil, reason: nil, answers: nil, at: Date())
            }
        }
    }

    private func recordPermission(
        _ request: PermissionRequest,
        behavior: String,
        scope: String?,
        reason: String?,
        answers: [String: [String]]?,
        at: Date?
    ) {
        let trimmedReason = reason?.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleanReason = (trimmedReason?.isEmpty == false) ? trimmedReason : nil
        let outcome: PermissionRecord.Outcome
        if behavior == "canceled" {
            outcome = .expired
        } else if request.isQuestion {
            if behavior == "allow" {
                let mapped: [PermissionRecord.Answer] = (request.questions ?? []).compactMap { question in
                    let values = (answers?[question.id] ?? []).filter { !$0.isEmpty }
                    guard !values.isEmpty else { return nil }
                    let shown = question.secret == true
                        ? values.map { _ in "••••••" }.joined(separator: ", ")
                        : values.joined(separator: ", ")
                    let label = question.header?.trimmingCharacters(in: .whitespacesAndNewlines)
                    return PermissionRecord.Answer(
                        label: (label?.isEmpty == false) ? label! : question.question,
                        value: shown
                    )
                }
                outcome = .answered(mapped)
            } else {
                outcome = .skipped
            }
        } else if behavior == "allow" {
            outcome = .allowed(scope: scope)
        } else {
            outcome = .denied(reason: cleanReason)
        }

        let summaryDetail: String? = if let command = request.command, !command.isEmpty {
            command
        } else if let changes = request.changes, !changes.isEmpty {
            changes.count == 1 ? changes[0].path : "\(changes.count) files"
        } else if let detail = request.detail, !detail.isEmpty {
            detail
        } else {
            nil
        }

        let record = PermissionRecord(
            requestId: request.id,
            kind: request.kind,
            title: request.title,
            detail: summaryDetail,
            outcome: outcome
        )
        append(.permission(record), at: at)
    }

    private func mergeUsage(_ delta: Usage) {
        var next = usage ?? Usage()
        if let v = delta.inputTokens { next.inputTokens = v }
        if let v = delta.outputTokens { next.outputTokens = v }
        if let v = delta.contextUsed { next.contextUsed = v }
        if let v = delta.contextWindow { next.contextWindow = v }
        if let v = delta.costUSD { next.costUSD = v }
        usage = next
    }

    func respond(_ request: PermissionRequest, with response: PermissionResponse) async {
        guard canRespondToPermission, let connection,
              pendingPermissions.contains(where: { $0.id == request.id }),
              respondingTo.insert(request.id).inserted
        else { return }
        permissionErrors.removeValue(forKey: request.id)
        defer { respondingTo.remove(request.id) }

        struct Params: Encodable {
            let sessionId: String
            let requestId: String
            let response: PermissionResponse
        }
        do {
            _ = try await connection.perform(
                "respond",
                Params(sessionId: sessionId, requestId: request.id, response: response),
                as: EmptyResult.self
            )
            if openRequests.removeValue(forKey: request.id) != nil {
                recordPermission(
                    request,
                    behavior: response.behavior,
                    scope: response.scope,
                    reason: response.message,
                    answers: response.answers,
                    at: Date()
                )
            } else if response.behavior == "deny",
                      let message = response.message?.trimmingCharacters(in: .whitespacesAndNewlines),
                      !message.isEmpty,
                      let index = items.lastIndex(where: {
                          if case .permission(let rec) = $0.content { return rec.requestId == request.id }
                          return false
                      }),
                      case .permission(let existing) = items[index].content {
                items[index].content = .permission(PermissionRecord(
                    requestId: existing.requestId,
                    kind: existing.kind,
                    title: existing.title,
                    detail: existing.detail,
                    outcome: .denied(reason: message)
                ))
            }
            removePermission(request.id)
        } catch let error as WireError where error.code == "NOT_FOUND" {
            openRequests.removeValue(forKey: request.id)
            removePermission(request.id)
        } catch {
            if pendingPermissions.contains(where: { $0.id == request.id }) {
                Haptics.failure()
                permissionErrors[request.id] = "Couldn’t send your response. \(friendly(error))"
            }
        }
    }

    /// The thread reads as ended only once the computer confirms it; the
    /// session.ended event that follows settles the rest.
    func endSession() async {
        struct Params: Encodable {
            let sessionId: String
        }
        do {
            guard let connection else { throw KleinClient.ClientError.closed }
            _ = try await connection.perform("session.close", Params(sessionId: sessionId), as: EmptyResult.self)
            live = false
        } catch {
            Haptics.failure()
            append(.notice(level: "error", message: "Couldn’t end the session. \(friendly(error))"))
        }
    }

    // MARK: - housekeeping

    /// Whether the computer lets this phone do that to the thread right now.
    func offers(_ action: ThreadAction) -> Bool { connection?.offers(action) ?? false }

    /// Renames, pins or archives the thread; false (with a notice saying
    /// why) when the computer refused.
    @discardableResult
    func update(title: String? = nil, pinned: Bool? = nil, archived: Bool? = nil) async -> Bool {
        do {
            guard let connection else { throw KleinClient.ClientError.closed }
            try await connection.updateSession(sessionId, title: title, pinned: pinned, archived: archived)
            return true
        } catch {
            Haptics.failure()
            let what = title != nil ? "rename" : pinned != nil ? (pinned == true ? "pin" : "unpin")
                : (archived == true ? "archive" : "unarchive")
            append(.notice(level: "error", message: "Couldn’t \(what) the thread. \(friendly(error))"))
            return false
        }
    }

    func delete() async -> Bool {
        do {
            guard let connection else { throw KleinClient.ClientError.closed }
            try await connection.deleteSession(sessionId)
            return true
        } catch {
            Haptics.failure()
            append(.notice(level: "error", message: "Couldn’t delete the thread. \(friendly(error))"))
            return false
        }
    }

    /// The new thread, listed but not yet open.
    func fork() async -> SessionInfo? {
        do {
            guard let connection else { throw KleinClient.ClientError.closed }
            return try await connection.forkSession(sessionId)
        } catch {
            Haptics.failure()
            append(.notice(level: "error", message: "Couldn’t fork the thread. \(friendly(error))"))
            return nil
        }
    }

    // MARK: - helpers

    private func setBusy(_ value: Bool) {
        busy = value
        if !value {
            busySince = nil
        } else if busySince == nil {
            busySince = turnStartedAt ?? Date()
        }
    }

    /// Tools still marked running when their turn is over (interrupted, or
    /// finished while this phone was away) will never report an outcome.
    private func closeRunningTools() {
        guard !toolItemIds.isEmpty else { return }
        toolItemIds.removeAll()
        for index in items.indices {
            if case .tool(var call) = items[index].content, call.running {
                call.outcome = "unknown"
                items[index].content = .tool(call)
            }
        }
    }

    /// Leading-edge flush: the first assistant/reasoning token of a block (or
    /// first delta after idle) renders immediately (0ms TTFT), while rapid bursts
    /// coalesce onto a 12ms (~83fps) cadence for silky ProMotion streaming.
    private func scheduleFlush() {
        let isFirstToken = (!pendingText.isEmpty && streamingMessageId == nil)
            || (!pendingReasoning.isEmpty && streamingReasoningId == nil)
        if isFirstToken || (!flushScheduled && (ContinuousClock.now - lastFlushAt) >= Self.flushInterval) {
            flushPendingDeltas()
            return
        }
        guard !flushScheduled else { return }
        flushScheduled = true
        let interval = Self.flushInterval
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: interval)
            self?.flushPendingDeltas()
        }
    }

    /// Lands buffered message text, reasoning deltas, and tool output chunks.
    /// Returns immediately when nothing is buffered so non-delta events
    /// (`turn.started`, `reasoning.completed`, `tool.completed`) never overwrite
    /// `lastFlushAt` and accidentally throttle the first token.
    private func flushPendingDeltas() {
        flushScheduled = false
        let hasPending = !pendingText.isEmpty || !pendingReasoning.isEmpty || !pendingToolOutputOrder.isEmpty
        guard hasPending else { return }
        lastFlushAt = ContinuousClock.now
        if !pendingText.isEmpty {
            let text = pendingText
            pendingText = ""
            appendStreaming(text: text)
        }
        if !pendingReasoning.isEmpty {
            let reasoning = pendingReasoning
            pendingReasoning = ""
            appendReasoning(text: reasoning)
        }
        if !pendingToolOutputOrder.isEmpty {
            let order = pendingToolOutputOrder
            let outputs = pendingToolOutputs
            pendingToolOutputOrder.removeAll(keepingCapacity: true)
            pendingToolOutputs.removeAll(keepingCapacity: true)
            let limit = Self.outputLimit
            let slack = Self.outputSlack
            for toolId in order {
                guard let chunk = outputs[toolId], !chunk.isEmpty, let itemId = toolItemIds[toolId] else { continue }
                updateTool(itemId) { call in
                    call.output += chunk
                    // utf8.count is O(1) and never below the character count.
                    guard call.output.utf8.count > limit + slack else { return }
                    let kept = call.output.suffix(limit)
                    call.droppedCount += call.output.distance(from: call.output.startIndex, to: kept.startIndex)
                    call.output = String(kept)
                }
            }
            streamTick &+= 1
        }
    }

    /// Moves the live `streamingAssistant` buffer into `items` under the same id.
    /// Pass `keepStreamingId: true` when committing mid-stream because another
    /// row (e.g. tool call, gap notice) landed before `message.completed` so
    /// completion/settlement updates the existing row in place without duplicating.
    @discardableResult
    private func commitStreamingAssistant(finalText: String? = nil, keepStreamingId: Bool = true) -> String? {
        guard let buf = streamingAssistant else { return nil }
        streamingAssistant = nil
        if !keepStreamingId {
            streamingMessageId = nil
        }
        let resolved = (finalText.flatMap { $0.isEmpty ? nil : $0 }) ?? buf.text
        let item = ChatItem(id: buf.id, content: .assistant(resolved), at: buf.at)
        itemIndexById[item.id] = items.count
        items.append(item)
        hasAssistantReply = true
        hasContent = true
        streamTick &+= 1
        return buf.id
    }

    private func appendStreaming(text: String) {
        if let buf = streamingAssistant {
            buf.text += text
            streamTick &+= 1
            return
        }
        if let id = streamingMessageId,
           let index = index(of: id),
           case .assistant(var existing) = items[index].content {
            items[index].content = .assistant("")
            existing += text
            items[index].content = .assistant(existing)
            streamTick &+= 1
            return
        }
        let buf = StreamingTextBuffer(id: newId(), text: text)
        streamingAssistant = buf
        streamingMessageId = buf.id
        hasAssistantReply = true
        hasContent = true
        streamTick &+= 1
    }

    /// Finalizes the streamed assistant message, or lands one that arrived
    /// whole as a new message — never over an earlier reply.
    private func finishAssistant(with text: String) {
        defer { streamingMessageId = nil }
        if streamingAssistant != nil {
            lastFinishedMessageId = commitStreamingAssistant(finalText: text, keepStreamingId: false)
            return
        }
        if let id = streamingMessageId, let index = index(of: id) {
            if !text.isEmpty { items[index].content = .assistant(text) }
            lastFinishedMessageId = id
            hasAssistantReply = true
            streamTick &+= 1
            return
        }
        guard !text.isEmpty else { return }
        // The same reply again (Cursor completes it, then the result repeats it).
        if let id = lastFinishedMessageId,
           let index = index(of: id),
           case .assistant(let existing) = items[index].content,
           existing == text {
            return
        }
        let item = ChatItem(id: newId(), content: .assistant(text), at: Date())
        lastFinishedMessageId = item.id
        appendItem(item)
    }

    /// The outcome of a turn that was running when the stream broke off: it
    /// completes the half-streamed message if there is one, and otherwise
    /// lands as a new message unless the transcript already ends with it.
    private func settleAssistant(with text: String) {
        guard !text.isEmpty else { return }
        if streamingMessageId != nil || streamingAssistant != nil {
            finishAssistant(with: text)
            return
        }
        if let id = lastFinishedMessageId,
           let index = index(of: id),
           case .assistant(let existing) = items[index].content,
           existing == text {
            return
        }
        append(.assistant(text), at: nil)
    }

    private func appendReasoning(text: String) {
        if streamingAssistant != nil { commitStreamingAssistant() }
        // After text in between, the block's next delta goes back to its
        // row: reasoning.completed settles the block in one place.
        if let id = streamingReasoningId ?? openReasoningId,
           let index = index(of: id),
           case .reasoning(var existing) = items[index].content {
            items[index].content = .reasoning("")
            existing += text
            items[index].content = .reasoning(existing)
            streamingReasoningId = id
            streamTick &+= 1
            return
        }
        let item = ChatItem(id: newId(), content: .reasoning(text), at: Date())
        streamingReasoningId = item.id
        openReasoningId = item.id
        appendItem(item)
    }

    /// The completed text is the block as the provider settled it: it
    /// replaces the deltas (which can interleave two streams), and lands
    /// as a new row when the provider streamed nothing.
    private func finishReasoning(with text: String?) {
        defer {
            streamingReasoningId = nil
            openReasoningId = nil
        }
        guard let text, !text.isEmpty else { return }
        if let id = openReasoningId,
           let index = index(of: id),
           case .reasoning = items[index].content {
            items[index].content = .reasoning(text)
            streamTick &+= 1
            return
        }
        append(.reasoning(text))
    }

    /// O(1) lookup for a row by id, falling back cleanly if indices shifted.
    private func index(of id: String) -> Int? {
        if let cached = itemIndexById[id], cached < items.count, items[cached].id == id {
            return cached
        }
        if let last = items.indices.last, items[last].id == id {
            itemIndexById[id] = last
            return last
        }
        if let found = items.lastIndex(where: { $0.id == id }) {
            itemIndexById[id] = found
            return found
        }
        return nil
    }

    private func appendItem(_ item: ChatItem) {
        if streamingAssistant != nil {
            commitStreamingAssistant()
        }
        itemIndexById[item.id] = items.count
        items.append(item)
        if firstPromptTitle == nil, case .user(let text) = item.content {
            firstPromptTitle = text.split(separator: "\n").first.map(String.init) ?? text
        }
        if case .assistant = item.content {
            hasAssistantReply = true
        }
        hasContent = true
        streamTick &+= 1
    }

    private func rebuildItemIndex() {
        var map: [String: Int] = [:]
        map.reserveCapacity(items.count)
        for (idx, item) in items.enumerated() {
            map[item.id] = idx
        }
        itemIndexById = map
    }

    private func updateTool(_ itemId: String, _ change: (inout ToolCall) -> Void) {
        guard let index = index(of: itemId), case .tool(var call) = items[index].content else { return }
        change(&call)
        items[index].content = .tool(call)
    }

    /// `at` defaults to now; pass nil for rows with no known time.
    private func append(_ content: ChatItem.Content, at: Date? = Date()) {
        appendItem(ChatItem(id: newId(), content: content, at: at))
    }

    private func newId() -> String {
        UUID().uuidString
    }

    /// turn.failed's code for a queued turn that never ran.
    private static let queueCanceled = "QUEUE_CANCELED"

    /// A queued turn someone took back, as opposed to one the session
    /// dropped as it ended (same code, the reason as its message).
    private static func takenBack(_ error: ErrorInfo?) -> Bool {
        error?.code == queueCanceled && error?.message == "canceled while queued"
    }

    private func friendly(_ error: Error) -> String {
        error.plain
    }
}
