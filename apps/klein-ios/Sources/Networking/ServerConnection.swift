import Foundation
import Observation

/// Supervises one paired server for the app's lifetime: connects, retries
/// with backoff forever, and re-attaches open sessions after every reconnect —
/// the "permanently connected" contract behind the QR pairing.
@MainActor
@Observable
final class ServerConnection: Identifiable {
    enum Status: Equatable {
        case connecting
        case connected
        case reconnecting
        case blocked(String)
        /// The server no longer accepts this pairing's token — terminal until
        /// the user scans a fresh code (which replaces this connection).
        case revoked
        /// The server speaks another protocol version. Pairing again can't
        /// fix it; updating one side can, so waking up tries again.
        case incompatible(serverProtocol: Int)
        case offline

        /// Nothing gets through until the user acts (pairs again, updates).
        var needsUser: Bool {
            switch self {
            case .blocked, .revoked, .incompatible: return true
            case .connecting, .connected, .reconnecting, .offline: return false
            }
        }
    }

    let server: PairedServer
    private(set) var status: Status = .connecting
    private(set) var providers: [ProviderStatus] = []
    /// True once the computer has said which agents it has.
    private(set) var providersDetected = false
    /// The last detect got no answer (failed or timed out).
    private(set) var detectFailed = false
    /// A detect is out: each agent's CLI is being started to ask it.
    var detecting: Bool { detection != nil }
    private(set) var sessions: [SessionInfo] = [] {
        didSet { rebuildSessionIndex() }
    }
    private(set) var projects: [ProjectInfo] = [] {
        didSet { rebuildProjectIndex() }
    }
    /// True once a session list has arrived — tells "loading" from "empty".
    private(set) var loaded = false
    /// The computer's themes and pets, when it shares them (the desktop app does).
    private(set) var appearance: AppearanceInfo?
    /// The biggest file this server takes; one bigger frame closes the socket.
    private(set) var uploadLimit = Wire.defaultUploadLimit
    /// What this computer lets the phone do to a thread (its hello says).
    private(set) var threadActions: Set<ThreadAction> = []
    /// Permission modes this server allows; nil means all modes are allowed.
    private(set) var permissionModes: [String]?
    /// Computers whose screens this one can open: itself, and those paired with it.
    private(set) var remoteComputers: [RemoteComputer] = []
    /// Why that list is missing, when asking for it failed.
    private(set) var remoteFailure: String?
    /// Agents here waiting for a person at a screen.
    private(set) var handoffs: [RemoteHandoff] = []

    var allowedPermissionModes: [ComposerOptions.Mode] {
        ComposerOptions.allowedModes(permissionModes)
    }

    private let token: String
    private var client: KleinClient?
    /// Negotiated wire optimization capabilities of the active socket.
    @ObservationIgnored private var clientCapabilities: Set<WireCapability> = []
    /// True when the server pushes session/project updates in real time (no 4s polling needed).
    /// Whether this computer sends files that replies link to. It stays true
    /// while the computer is away, so links don't come and go with it.
    private(set) var sendsLinkedFiles = false
    var hasPushSync: Bool { clientCapabilities.contains(.pushSync) }
    /// Session currently displayed in `ChatView`, prioritized first on reconnect.
    @ObservationIgnored var activeSessionId: String?
    /// True shortly after a fresh connection so `HomeView` doesn't duplicate `refreshWorkspace()`.
    var recentlyConnected: Bool {
        lastConnectedAt.map { ContinuousClock.now - $0 < .seconds(2) } ?? false
    }
    @ObservationIgnored private var backgroundedAt: ContinuousClock.Instant?
    @ObservationIgnored private var lastConnectedAt: ContinuousClock.Instant?
    @ObservationIgnored private var preferImmediateReconnect = false
    @ObservationIgnored private var sessionById: [String: SessionInfo] = [:]
    @ObservationIgnored private var projectNameByPath: [String: String] = [:]
    @ObservationIgnored private var cacheSaveTask: Task<Void, Never>?
    @ObservationIgnored private var retired = false
    private static let cacheWrites = DispatchQueue(label: "com.yvescomputer.klein.workspace-cache", qos: .utility)
    private var supervisor: Task<Void, Never>?
    private var backoffTask: Task<Void, Never>?
    /// Bumped on every stop: a supervisor (or socket) from an earlier run
    /// sees a stale number and leaves this connection's state alone.
    private var generation = 0
    /// Consecutive failed attempts; drives the backoff and the offline state.
    private var failures = 0
    private var controllers: [String: SessionController] = [:]
    /// When appearance/projects were last asked for: the list polls every few
    /// seconds, while themes and projects change far less often.
    @ObservationIgnored private var appearanceAskedAt: Date?
    @ObservationIgnored private var projectsAskedAt: Date?
    @ObservationIgnored private var sessionsETag: String?
    @ObservationIgnored private var projectsETag: String?
    @ObservationIgnored private var appearanceETag: String?
    private var modelCache: [String: [ModelInfo]] = [:]
    /// Providers this server can't list models for (it said so); cleared
    /// on every new connection, since the server may have been updated.
    private var discoveryUnsupported: Set<String> = []
    /// One discovery per provider at a time; later callers share it.
    private var discoveries: [String: Task<[ModelInfo], Never>] = [:]
    /// One detect at a time; later callers share it.
    private var detection: Task<Void, Never>?
    /// Throwaway sessions an older server needed for discovery: never listed.
    private var probeSessionIds: Set<String> = []
    /// Threads this phone is opening, with the seq their attach replays
    /// from. Only these (and creates) may start a controller; any other
    /// attach reply belongs to one released meanwhile.
    private var pendingOpens: [String: Int] = [:]
    /// Retrying an incompatible server without showing "Connecting…".
    private var quietRetry = false

    /// Failed attempts before "reconnecting" settles into "offline".
    private static let offlineAfter = 3
    /// How much of a thread an open replays: the server buffers 5000
    /// events, and the margin covers what lands between list and attach.
    private static let replayWindow = 4500
    /// Threads left recently stay subscribed: instant to reopen, and
    /// readable offline.
    private static let keepRecent = 5
    private static let keepLeftFor: TimeInterval = 10 * 60

    nonisolated var id: UUID { server.id }

    init(server: PairedServer, token: String) {
        self.server = server
        self.token = token
        loadWorkspaceCache()
    }

    private struct CachedWorkspace: Codable {
        let sessions: [SessionInfo]
        let projects: [ProjectInfo]
    }

    private var cacheURL: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("klein-workspace-\(server.id.uuidString).json")
    }

    private func loadWorkspaceCache() {
        // Offline session titles can contain a first message. Protect older
        // cache files as well as new writes while the phone is locked.
        guard let url = cacheURL else { return }
        try? FileManager.default.setAttributes([.protectionKey: FileProtectionType.complete], ofItemAtPath: url.path)
        guard let data = try? Data(contentsOf: url),
              let cached = try? JSONDecoder().decode(CachedWorkspace.self, from: data)
        else { return }
        if !cached.projects.isEmpty { projects = cached.projects }
        if !cached.sessions.isEmpty {
            sessions = cached.sessions
            loaded = true
        }
    }

    private func scheduleCacheSave() {
        guard !retired, let url = cacheURL else { return }
        let snapshot = CachedWorkspace(sessions: sessions, projects: projects)
        cacheSaveTask?.cancel()
        cacheSaveTask = Task {
            try? await Task.sleep(for: .milliseconds(300))
            guard !Task.isCancelled else { return }
            Self.cacheWrites.async {
                guard let data = try? JSONEncoder().encode(snapshot) else { return }
                try? data.write(to: url, options: [.atomic, .completeFileProtection])
            }
        }
    }

    /// A replaced connection can never write to the new pairing's cache.
    /// A re-pair keeps offline history. Forget removes the cache as well.
    func retire(removeCache: Bool) {
        stop()
        retired = true
        cacheSaveTask?.cancel()
        guard removeCache, let url = cacheURL else { return }
        // Serialize with any save already submitted before the user tapped Forget.
        Self.cacheWrites.async { try? FileManager.default.removeItem(at: url) }
    }

    func start() {
        guard supervisor == nil else { return }
        let generation = self.generation
        supervisor = Task { await supervise(generation) }
    }

    func stop() {
        generation += 1
        supervisor?.cancel()
        supervisor = nil
        backoffTask?.cancel()
        quietRetry = false
        let current = client
        client = nil
        Task { await current?.close() }
        status = .offline
    }

    func retryNow() {
        stop()
        failures = 0
        status = .connecting
        start()
    }

    /// Records when the app entered background so `wake()` can skip probing
    /// sockets that the OS or server heartbeat already tore down.
    func noteBackgrounded() {
        if backgroundedAt == nil {
            backgroundedAt = ContinuousClock.now
        }
    }

    /// The app came to the foreground or the network changed. After >=12s in
    /// background (past server heartbeat / iOS socket suspension) or a network
    /// switch, tear down and reconnect immediately at 0ms backoff; for brief
    /// pauses, run a fast 450ms liveness probe.
    func wake(networkChanged: Bool = false) {
        let awayDuration = backgroundedAt.map { ContinuousClock.now - $0 }
        backgroundedAt = nil
        switch status {
        case .connected:
            guard let client else { return }
            if networkChanged || (awayDuration.map { $0 >= .seconds(12) } ?? false) {
                preferImmediateReconnect = true
                failures = 0
                let stale = client
                self.client = nil
                clientCapabilities = []
                status = .reconnecting
                Task { await stale.close() }
                return
            }
            Task {
                if await client.probe(timeout: 0.45) { return }
                if self.client === client {
                    self.preferImmediateReconnect = true
                    self.failures = 0
                }
                await client.close()
            }
        case .connecting, .reconnecting, .offline:
            guard supervisor != nil else { return }
            failures = 0
            backoffTask?.cancel()
        case .incompatible:
            // The supervisor gave up; one side may have been updated since.
            // Retried without leaving the state: every foregrounding (Control
            // Centre counts) would flash "Connecting…" and back otherwise.
            let shown = status
            stop()
            status = shown
            failures = 0
            quietRetry = true
            start()
        case .blocked, .revoked:
            break
        }
    }

    func supports(_ capability: WireCapability) -> Bool {
        clientCapabilities.contains(capability)
    }

    /// The live read model of a session this phone has opened, if any.
    func controller(for sessionId: String) -> SessionController? {
        controllers[sessionId]
    }

    /// O(1) lookup for a listed session while still tracking observation on `sessions`.
    func session(for sessionId: String) -> SessionInfo? {
        guard !sessions.isEmpty else { return nil }
        return sessionById[sessionId]
    }

    /// O(1) project display name lookup while tracking observation on `projects`.
    func projectName(for cwd: String?) -> String? {
        guard let cwd, !cwd.isEmpty else { return nil }
        if !projects.isEmpty, let name = projectNameByPath[cwd] { return name }
        return (cwd as NSString).lastPathComponent
    }

    private func rebuildSessionIndex() {
        var map: [String: SessionInfo] = [:]
        map.reserveCapacity(sessions.count)
        for info in sessions { map[info.sessionId] = info }
        sessionById = map
    }

    private func rebuildProjectIndex() {
        var map: [String: String] = [:]
        map.reserveCapacity(projects.count)
        for project in projects where map[project.path] == nil {
            map[project.path] = project.name
        }
        projectNameByPath = map
    }

    // MARK: - session API

    func refresh() async {
        guard client != nil else { return }
        async let detection: Void = detectProviders()
        await refreshWorkspace()
        await detection
        // Warm the per-provider model cache off live sessions, so the
        // new-task sheet can offer real model lists before its session
        // exists. Nobody waits on it.
        Task {
            for info in sessions where info.live && modelCache[info.provider] == nil {
                _ = await models(for: info.sessionId, provider: info.provider)
            }
        }
    }

    /// Which agents the computer has, and whether each can run. Slow: the
    /// server starts every agent's CLI to ask.
    func detectProviders() async {
        if let running = detection { return await running.value }
        guard let client else { return }
        let detect = Task {
            do {
                let detected = try await client.request("detect", EmptyParams(), as: DetectResult.self, timeout: 30)
                guard client === self.client else { return }
                providers = detected.statuses
                providersDetected = true
                detectFailed = false
            } catch {
                if client === self.client { detectFailed = true }
            }
        }
        detection = detect
        await detect.value
        detection = nil
    }

    /// Lists are independent of CLI detection, so history appears immediately.
    func refreshWorkspace() async {
        async let projectRefresh: Void = refreshProjects()
        async let appearanceRefresh: Void = refreshAppearance()
        await refreshSessions()
        await projectRefresh
        await appearanceRefresh
    }

    /// The computer's themes and pets. An older server doesn't know the op
    /// and the appearance stays nil.
    func refreshAppearance(force: Bool = false) async {
        guard let client else { return }
        let supportsETag = clientCapabilities.contains(.etag)
        let minInterval: TimeInterval = supportsETag ? 30 : 60
        if !force, let asked = appearanceAskedAt, Date().timeIntervalSince(asked) < minInterval { return }
        appearanceAskedAt = Date()
        struct Params: Encodable {
            var ifNoneMatch: String?
        }
        struct AppearanceResponse: Decodable {
            let themes: [AppearanceInfo.ThemeInfo]
            let theme: String
            let mode: String
            let pets: [AppearanceInfo.PetInfo]
            let pet: String
            var etag: String?
            var notModified: Bool?

            var info: AppearanceInfo {
                AppearanceInfo(themes: themes, theme: theme, mode: mode, pets: pets, pet: pet)
            }
        }
        let params = Params(ifNoneMatch: supportsETag ? appearanceETag : nil)
        guard let response = try? await client.request("appearance.get", params, as: AppearanceResponse.self),
              client === self.client else { return }
        if let etag = response.etag { appearanceETag = etag }
        if response.notModified == true { return }
        let info = response.info
        if info != appearance { appearance = info }
    }

    /// One of the computer's pets' sprite sheets, PNG or WebP.
    func petSheet(_ id: String) async throws -> Data {
        guard let client else { throw KleinClient.ClientError.closed }
        if clientCapabilities.contains(.httpBlobs),
           let blob = try? await client.fetchPetSheetBlob(id: id),
           let bytes = blob.data, !bytes.isEmpty {
            return bytes
        }
        struct Params: Encodable { let id: String }
        struct Sheet: Decodable { let data: String }
        let sheet = try await client.request("pets.sheet", Params(id: id), as: Sheet.self, timeout: 60)
        guard let data = Data(base64Encoded: sheet.data) else { throw KleinClient.ClientError.closed }
        return data
    }

    func refreshProjects(force: Bool = false) async {
        guard let client else { return }
        let supportsETag = clientCapabilities.contains(.etag)
        let minInterval: TimeInterval = supportsETag ? 20 : 60
        if !force, let asked = projectsAskedAt, Date().timeIntervalSince(asked) < minInterval { return }
        projectsAskedAt = Date()
        struct Params: Encodable {
            var ifNoneMatch: String?
        }
        struct ProjectList: Decodable {
            let projects: [ProjectInfo]
            var etag: String?
            var notModified: Bool?
        }
        let params = Params(ifNoneMatch: supportsETag ? projectsETag : nil)
        guard let list = try? await client.request("projects.list", params, as: ProjectList.self),
              client === self.client else { return }
        if let etag = list.etag { projectsETag = etag }
        if list.notModified == true { return }
        if list.projects != projects {
            projects = list.projects
            scheduleCacheSave()
        }
    }

    /// Just the session list — cheap enough to poll while the list is on screen.
    func refreshSessions() async {
        guard let client else { return }
        let supportsETag = clientCapabilities.contains(.etag)
        struct Params: Encodable {
            let stopped = true
            var ifNoneMatch: String?
        }
        let params = Params(ifNoneMatch: supportsETag ? sessionsETag : nil)
        guard
            let list = try? await client.request("session.list", params, as: SessionList.self),
            client === self.client
        else { return }
        if let etag = list.etag { sessionsETag = etag }
        if list.notModified == true {
            loaded = true
            return
        }
        let listed = list.sessions
            .filter { !probeSessionIds.contains($0.sessionId) }
            .sorted { $0.createdAt > $1.createdAt }
        // Polled every few seconds: only publish an actual change.
        if listed != sessions {
            sessions = listed
            scheduleCacheSave()
        }
        loaded = true
    }

    /// One session by id, stopped ones too: a link can name a thread whose
    /// agent the computer stopped, and attaching brings it back. Servers
    /// that don't know `stopped` list live ones only.
    func findSession(_ sessionId: String) async throws -> SessionInfo? {
        guard let client else { throw KleinClient.ClientError.closed }
        struct Params: Encodable { let stopped = true }
        let list = try await client.request("session.list", Params(), as: SessionList.self)
        return list.sessions.first { $0.sessionId == sessionId }
    }

    /// Best-effort pre-warm hint while the user types in `NewSessionSheet`.
    func warmSession(
        provider: String,
        cwd: String?,
        permissionMode: String = "accept-edits",
        model: String? = nil,
        reasoningEffort: String? = nil
    ) async {
        guard let client,
              clientCapabilities.contains(.warmSession),
              let cwd, !cwd.isEmpty
        else { return }
        struct Params: Encodable {
            let provider: String
            let cwd: String
            var permissionMode: String?
            var model: String?
            var reasoningEffort: String?
        }
        struct WarmResult: Decodable {
            let warmed: Bool
        }
        _ = try? await client.request(
            "session.warm",
            Params(
                provider: provider,
                cwd: cwd,
                permissionMode: permissionMode,
                model: model,
                reasoningEffort: reasoningEffort
            ),
            as: WarmResult.self,
            timeout: 15
        )
    }

    /// Creates an optimistic `SessionController` immediately so `ChatView` opens
    /// at 0ms with the user's prompt while `session.create` runs in flight.
    /// Uses 1-RTT `"create-with-prompt"` when negotiated, with seamless fallback
    /// to 2-step `session.create` -> `prompt` on older servers.
    func startOptimisticSession(
        provider: String,
        cwd: String?,
        permissionMode: String = "accept-edits",
        model: String? = nil,
        reasoningEffort: String? = nil,
        prompt: String,
        attachments: [String] = []
    ) -> SessionController {
        let pendingId = "pending-\(UUID().uuidString)"
        let turnId = UUID().uuidString
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let hasInput = !trimmed.isEmpty || !attachments.isEmpty
        let useCombined = clientCapabilities.contains(.createWithPrompt) && hasInput
        let controller = SessionController(
            pendingId: pendingId,
            provider: provider,
            cwd: cwd,
            model: model,
            permissionMode: permissionMode,
            effort: reasoningEffort,
            initialText: prompt,
            attachments: attachments,
            turnId: turnId,
            expectsClientPrompt: !useCombined && hasInput,
            connection: self
        )
        controllers[pendingId] = controller
        activeSessionId = pendingId

        Task { [weak self] in
            guard let self else { return }
            guard let client = self.client else {
                self.controllers.removeValue(forKey: pendingId)
                if self.activeSessionId == pendingId { self.activeSessionId = nil }
                controller.failCreation(error: KleinClient.ClientError.closed, turnId: turnId)
                return
            }
            struct Options: Encodable {
                var cwd: String?
                let permissionMode: String
                var model: String?
                var reasoningEffort: String?
            }
            struct Params: Encodable {
                let provider: String
                let options: Options
                var initialPrompt: InitialPrompt?
            }
            let options = Options(
                cwd: cwd,
                permissionMode: permissionMode,
                model: model,
                reasoningEffort: reasoningEffort
            )
            let initialPrompt: InitialPrompt? = if useCombined {
                InitialPrompt(
                    turnId: turnId,
                    input: WireUserInput.make(text: trimmed, attachments: attachments),
                    options: reasoningEffort.map { WireTurnOptions(reasoningEffort: $0) }
                )
            } else {
                nil
            }
            do {
                _ = try await client.request(
                    "session.create",
                    Params(provider: provider, options: options, initialPrompt: initialPrompt),
                    as: SessionIdResult.self,
                    timeout: 90,
                    attaches: true,
                    attachTag: pendingId
                )
                if !useCombined && hasInput {
                    await controller.deliverInitialPrompt(
                        turnId: turnId,
                        text: trimmed,
                        attachments: attachments,
                        effort: reasoningEffort
                    )
                }
                if !self.hasPushSync {
                    Task { await self.refreshSessions() }
                }
            } catch {
                self.controllers.removeValue(forKey: pendingId)
                if self.activeSessionId == pendingId { self.activeSessionId = nil }
                controller.failCreation(error: error, turnId: turnId)
            }
        }
        return controller
    }

    func createSession(
        provider: String,
        cwd: String?,
        permissionMode: String = "accept-edits",
        model: String? = nil,
        reasoningEffort: String? = nil
    ) async throws -> SessionController {
        guard let client else { throw KleinClient.ClientError.closed }
        struct Options: Encodable {
            var cwd: String?
            let permissionMode: String
            var model: String?
            var reasoningEffort: String?
        }
        struct Params: Encodable {
            let provider: String
            let options: Options
        }
        let options = Options(
            cwd: cwd,
            permissionMode: permissionMode,
            model: model,
            reasoningEffort: reasoningEffort
        )
        // Starting an agent CLI can take a while on a cold machine.
        // route() already decoded Snapshot and delivered it to adopt(); decode
        // SessionIdResult here to avoid double-decoding the full Snapshot.
        let created = try await client.request(
            "session.create",
            Params(provider: provider, options: options),
            as: SessionIdResult.self,
            timeout: 90,
            attaches: true
        )
        // The socket already handed the reply to adopt(), in order with the
        // session's first frames.
        guard let controller = controllers[created.sessionId] else { throw KleinClient.ClientError.closed }
        if controller.permissionMode == nil {
            controller.notePermissionMode(permissionMode)
        }
        if !hasPushSync {
            Task { await refreshSessions() }
        }
        return controller
    }

    func openSession(_ info: SessionInfo) async throws -> SessionController {
        if let existing = controllers[info.sessionId], existing.live || info.resumable != true {
            return existing
        }
        guard let client else { throw KleinClient.ClientError.closed }
        struct Params: Encodable {
            let sessionId: String
            let afterSeq: Int
            var maxSettledTurns: Int?
        }
        // Replayed rather than summarised: the events carry tool activity
        // and a reply that's mid-stream, which the snapshot alone can't
        // show. A long thread replays its recent window; older turns come
        // from the snapshot.
        let afterSeq = max(0, info.lastSeq - Self.replayWindow)
        let maxSettled = clientCapabilities.contains(.deltaAttach) ? 50 : nil
        pendingOpens[info.sessionId] = afterSeq
        defer { pendingOpens[info.sessionId] = nil }
        // route() already decodes AttachResult and hands it to adopt(); decode
        // EmptyResult here to check ok/error without double-decoding Snapshot.
        _ = try await client.request(
            "session.attach",
            Params(sessionId: info.sessionId, afterSeq: afterSeq, maxSettledTurns: maxSettled),
            as: EmptyResult.self,
            timeout: 90,
            attaches: true
        )
        guard let controller = controllers[info.sessionId] else { throw KleinClient.ClientError.closed }
        // The replay lands behind the reply. Opening the chat before it
        // has would show the thread building itself up row by row.
        await controller.untilReplayed(atMost: 10)
        return controller
    }

    /// Models the provider can use, via the session's listModels — cached per
    /// provider so the new-task sheet can offer them before a session exists.
    /// Empty when the server doesn't implement the op (klein-kit serve today).
    func models(for sessionId: String, provider: String) async -> [ModelInfo] {
        if let cached = modelCache[provider] { return cached }
        guard let client else { return [] }
        struct Params: Encodable {
            let sessionId: String
        }
        guard
            let all = try? await client.request(
                "listModels",
                Params(sessionId: sessionId),
                as: [ModelInfo].self,
                timeout: 30
            )
        else { return [] }
        let visible = all.filter { $0.hidden != true }
        if !visible.isEmpty { modelCache[provider] = visible }
        return visible
    }

    func cachedModels(provider: String) -> [ModelInfo] {
        modelCache[provider] ?? []
    }

    /// A model's display name when the provider's list is known here, else its id.
    func modelLabel(_ id: String, provider: String) -> String {
        modelCache[provider]?.named(id)?.label ?? ModelList.formatModelName(id)
    }

    func downloadLinked(sessionId: String, link: String) async throws -> URL {
        guard let client else { throw KleinClient.ClientError.closed }
        return try await client.downloadLinked(sessionId: sessionId, link: link)
    }

    func downloadMedia(sessionId: String, id: String) async throws -> (file: URL, mime: String?) {
        guard let client else { throw KleinClient.ClientError.closed }
        return try await client.downloadMedia(sessionId: sessionId, id: id)
    }

    /// Sends a client file to the server machine; returns the server path,
    /// ready to reference from file/image turn parts.
    func upload(name: String, data: Data) async throws -> String {
        guard let client else { throw KleinClient.ClientError.closed }
        // An oversized frame doesn't fail the upload, it closes the socket
        // and every thread on it.
        guard data.count <= uploadLimit else { throw UploadError.tooLarge(uploadLimit) }
        if clientCapabilities.contains(.httpBlobs) {
            if let path = try? await client.uploadBlob(name: name, data: data) {
                return path
            }
        }
        struct Params: Encodable {
            let name: String
            let data: String
        }
        struct UploadResult: Decodable {
            let path: String
        }
        let encoded = await Task.detached(priority: .userInitiated) { data.base64EncodedString() }.value
        let result = try await client.request(
            "upload",
            Params(name: name, data: encoded),
            as: UploadResult.self,
            timeout: 180,
            bulk: true
        )
        return result.path
    }

    /// Working directories the server advertises for new sessions.
    func listProjects() async -> [ProjectInfo] {
        await refreshProjects(force: true)
        return projects
    }

    /// Subfolders of `path` on the server; nil starts at its home (or its
    /// project list, when it only lets agents work inside its projects).
    func listFolders(_ path: String?) async throws -> DirectoryListing {
        guard let client else { throw KleinClient.ClientError.closed }
        struct Params: Encodable {
            let path: String?
        }
        do {
            return try await client.request("fs.list", Params(path: path), as: DirectoryListing.self)
        } catch let error as WireError {
            throw olderServer(error)
        }
    }

    /// Creates `name` inside `parent` on the server; returns the new folder's path.
    func makeFolder(parent: String, name: String) async throws -> String {
        guard let client else { throw KleinClient.ClientError.closed }
        struct Params: Encodable {
            let parent: String
            let name: String
        }
        struct Made: Decodable {
            let path: String
        }
        do {
            return try await client.request("fs.mkdir", Params(parent: parent, name: name), as: Made.self).path
        } catch let error as WireError {
            throw olderServer(error)
        }
    }

    /// Servers from before folder browsing reject the op by name; say what to do instead.
    private func olderServer(_ error: WireError) -> Error {
        guard error.message.hasPrefix("unknown op") else { return error }
        return OlderServerError(serverName: server.name)
    }

    // MARK: - remote server settings & MCP

    func getServerSettings() async throws -> ServerSettings {
        guard let client else { throw KleinClient.ClientError.closed }
        do {
            let settings = try await client.request("settings.get", EmptyParams(), as: ServerSettings.self)
            permissionModes = settings.permissionModes
            if let maxUpload = settings.maxUploadBytes { uploadLimit = maxUpload }
            return settings
        } catch let error as WireError {
            throw olderServer(error)
        }
    }

    func updateServerSettings(_ patch: ServerSettingsPatch) async throws -> ServerSettings {
        guard let client else { throw KleinClient.ClientError.closed }
        do {
            let updated = try await client.request("settings.update", patch, as: ServerSettings.self)
            permissionModes = updated.permissionModes
            if let maxUpload = updated.maxUploadBytes { uploadLimit = maxUpload }
            if updated.desktop != nil {
                Task { await refreshAppearance(force: true) }
            }
            return updated
        } catch let error as WireError {
            throw olderServer(error)
        }
    }

    /// Returns nil when the server does not host an MCP endpoint (e.g. Desktop Klein).
    func mcpStatus() async throws -> McpStatus? {
        guard let client else { throw KleinClient.ClientError.closed }
        do {
            return try await client.request("mcp.status", EmptyParams(), as: McpStatus.self)
        } catch let error as WireError where error.code == "NOT_FOUND" || error.message.hasPrefix("unknown op") {
            return nil
        }
    }

    func configureMcp(enabled: Bool? = nil, publicUrl: PatchValue<String>? = nil) async throws -> McpStatus {
        guard let client else { throw KleinClient.ClientError.closed }
        struct Params: Encodable {
            var enabled: Bool?
            var publicUrl: PatchValue<String>?
        }
        return try await client.request(
            "mcp.configure",
            Params(enabled: enabled, publicUrl: publicUrl),
            as: McpStatus.self
        )
    }

    func createMcpKey(name: String, maxMode: String) async throws -> McpKeyCreated {
        guard let client else { throw KleinClient.ClientError.closed }
        struct Params: Encodable {
            let name: String
            let maxMode: String
        }
        return try await client.request(
            "mcp.keys.create",
            Params(name: name, maxMode: maxMode),
            as: McpKeyCreated.self
        )
    }

    func revokeMcpKey(keyId: String) async throws -> McpStatus {
        guard let client else { throw KleinClient.ClientError.closed }
        struct Params: Encodable {
            let keyId: String
        }
        return try await client.request("mcp.keys.revoke", Params(keyId: keyId), as: McpStatus.self)
    }

    /// Model list for a provider with no live session. Servers with
    /// models.list answer without a session; older ones need a throwaway
    /// read-only session. A definite "can't" sticks for this connection, so
    /// a server without discovery doesn't pay a CLI spawn on every open; a
    /// failed or offline attempt is simply tried again next time.
    func discoverModels(provider: String) async -> [ModelInfo] {
        if let cached = modelCache[provider] { return cached }
        if discoveryUnsupported.contains(provider) { return [] }
        if let running = discoveries[provider] { return await running.value }
        guard let client else { return [] }
        let discovery = Task { await discover(provider: provider, over: client) }
        discoveries[provider] = discovery
        let found = await discovery.value
        discoveries[provider] = nil
        return found
    }

    private func discover(provider: String, over client: KleinClient) async -> [ModelInfo] {
        struct Params: Encodable {
            let provider: String
        }
        do {
            let all = try await client.request(
                "models.list",
                Params(provider: provider),
                as: [ModelInfo].self,
                timeout: 90
            )
            return remember(all, provider: provider)
        } catch let error as WireError where error.message.hasPrefix("unknown op") {
            return await discoverThroughSession(provider: provider, over: client)
        } catch is WireError {
            discoveryUnsupported.insert(provider)
            return []
        } catch {
            return []
        }
    }

    /// Servers from before models.list: create, ask, close.
    private func discoverThroughSession(provider: String, over client: KleinClient) async -> [ModelInfo] {
        struct Options: Encodable {
            let permissionMode = "read-only"
        }
        struct CreateParams: Encodable {
            let provider: String
            let options = Options()
        }
        struct SessionParams: Encodable {
            let sessionId: String
        }
        let snapshot: Snapshot
        do {
            snapshot = try await client.request(
                "session.create",
                CreateParams(provider: provider),
                as: Snapshot.self,
                timeout: 90
            )
        } catch is WireError {
            discoveryUnsupported.insert(provider)
            return []
        } catch {
            return []
        }
        probeSessionIds.insert(snapshot.sessionId)
        let found: [ModelInfo]
        do {
            let all = try await client.request(
                "listModels",
                SessionParams(sessionId: snapshot.sessionId),
                as: [ModelInfo].self,
                timeout: 30
            )
            found = remember(all, provider: provider)
        } catch is WireError {
            discoveryUnsupported.insert(provider)
            found = []
        } catch {
            found = []
        }
        _ = try? await client.request(
            "session.close",
            SessionParams(sessionId: snapshot.sessionId),
            as: EmptyResult.self
        )
        return found
    }

    private func remember(_ all: [ModelInfo], provider: String) -> [ModelInfo] {
        let visible = all.filter { $0.hidden != true }
        if visible.isEmpty {
            discoveryUnsupported.insert(provider)
        } else {
            modelCache[provider] = visible
        }
        return visible
    }

    /// Ends a hosted session for every client and refreshes the list;
    /// throws when the computer didn't confirm it.
    func endSession(_ sessionId: String) async throws {
        struct Params: Encodable {
            let sessionId: String
        }
        do {
            _ = try await perform("session.close", Params(sessionId: sessionId), as: EmptyResult.self)
        } catch {
            await refreshSessions()
            throw error
        }
        // Ended for good: don't reattach it after every reconnect.
        if let controller = controllers[sessionId] {
            controller.markEnded()
            closeController(controller)
        }
        await refreshSessions()
    }

    /// Whether a thread action can be asked for right now: the computer
    /// offers it and is reachable.
    func offers(_ action: ThreadAction) -> Bool {
        status == .connected && threadActions.contains(action)
    }

    /// Renames, pins or archives a thread. The list shows the change at
    /// once; a refusal puts it back. Archiving stops the thread's agent, so
    /// this phone stops following it too.
    @discardableResult
    func updateSession(
        _ sessionId: String,
        title: String? = nil,
        pinned: Bool? = nil,
        archived: Bool? = nil
    ) async throws -> SessionInfo {
        struct Params: Encodable {
            let sessionId: String
            var title: String?
            var pinned: Bool?
            var archived: Bool?
        }
        struct Updated: Decodable { let session: SessionInfo }
        if let index = sessions.firstIndex(where: { $0.sessionId == sessionId }) {
            if let title { sessions[index].title = title }
            if let pinned { sessions[index].pinned = pinned }
            if let archived { sessions[index].archived = archived }
        }
        let updated: SessionInfo
        do {
            updated = try await perform(
                "session.update",
                Params(sessionId: sessionId, title: title, pinned: pinned, archived: archived),
                as: Updated.self
            ).session
        } catch {
            await refreshSessions()
            throw error
        }
        if archived == true, let controller = controllers[sessionId] { closeController(controller) }
        if let index = sessions.firstIndex(where: { $0.sessionId == sessionId }) { sessions[index] = updated }
        await refreshSessions()
        return updated
    }

    /// Deletes a thread for good, on the computer too.
    func deleteSession(_ sessionId: String) async throws {
        struct Params: Encodable { let sessionId: String }
        do {
            _ = try await perform("session.delete", Params(sessionId: sessionId), as: EmptyResult.self)
        } catch {
            await refreshSessions()
            throw error
        }
        if let controller = controllers[sessionId] { closeController(controller) }
        sessions.removeAll { $0.sessionId == sessionId }
        await refreshSessions()
    }

    /// A new thread carrying on from this one's whole conversation, listed
    /// but not yet open: attach to it like any listed thread.
    func forkSession(_ sessionId: String) async throws -> SessionInfo {
        struct Params: Encodable { let sessionId: String }
        struct Forked: Decodable { let session: SessionInfo }
        // Copying a long transcript can take the computer a moment.
        let forked = try await perform("session.fork", Params(sessionId: sessionId), as: Forked.self, timeout: 60).session
        await refreshSessions()
        return forked
    }

    /// Stops streaming threads this phone left a while ago, unless they
    /// still have work in flight (a running turn, an approval, an unsent
    /// message); reopening one attaches again. The few most recently left
    /// stay, and nothing is released offline: a detach can't be sent, and
    /// the controller is the only copy of the transcript on the phone.
    func releaseIdleControllers(keeping current: SessionController?) {
        guard status == .connected else { return }
        let idle = controllers.values
            .filter { $0 !== current && $0.canRelease }
            .sorted { ($0.leftAt ?? .distantPast) > ($1.leftAt ?? .distantPast) }
        let cutoff = Date().addingTimeInterval(-Self.keepLeftFor)
        for (rank, controller) in idle.enumerated()
        where rank >= Self.keepRecent || (controller.leftAt ?? .distantPast) < cutoff {
            closeController(controller)
        }
    }

    func closeController(_ controller: SessionController) {
        controllers.removeValue(forKey: controller.sessionId)
        detach(controller.sessionId)
    }

    private func detach(_ sessionId: String) {
        guard let client else { return }
        struct Params: Encodable {
            let sessionId: String
        }
        Task {
            _ = try? await client.request("session.detach", Params(sessionId: sessionId), as: EmptyResult.self)
        }
    }

    func perform<P: Encodable, R: Decodable>(
        _ op: String,
        _ params: P,
        as type: R.Type,
        timeout: Double = KleinClient.defaultTimeout
    ) async throws -> R {
        guard let client else { throw KleinClient.ClientError.closed }
        return try await client.request(op, params, as: type, timeout: timeout)
    }

    /// A controller found a hole in its event stream: replay from its cursor.
    func resync(_ controller: SessionController) {
        guard let client else { return }
        Task { await reattach(controller, over: client) }
    }

    // MARK: - screens

    /// Computers and waiting agents. Quiet on a Klein without remote control.
    func refreshRemote() async {
        guard let client, clientCapabilities.contains(.remoteControl) else { return }
        do {
            let listing = try await client.request("remote.list", EmptyParams(), as: RemoteListing.self)
            guard client === self.client else { return }
            if listing.computers != remoteComputers { remoteComputers = listing.computers }
            if listing.handoffs != handoffs { handoffs = listing.handoffs }
            remoteFailure = nil
        } catch {
            guard client === self.client, remoteComputers.isEmpty else { return }
            remoteFailure = (error as? LocalizedError)?.errorDescription ?? "It didn’t answer."
        }
    }

    /// Tells this phone from another of the same name, on any network. Says nothing else about it.
    private static let deviceId: String = {
        let key = "screen-device-id"
        if let known = UserDefaults.standard.string(forKey: key) { return known }
        let made = UUID().uuidString
        UserDefaults.standard.set(made, forKey: key)
        return made
    }()

    func openScreen(computer: String, display: String?, handoff: String?, device: String) async throws -> RemoteOpened {
        struct Params: Encodable {
            let computer: String
            var display: String?
            var handoff: String?
            let device: String
            let deviceId: String
        }
        return try await perform(
            "remote.open",
            Params(computer: computer, display: display, handoff: handoff, device: device, deviceId: Self.deviceId),
            as: RemoteOpened.self
        )
    }

    func closeScreen(_ session: String) async {
        struct Params: Encodable { let session: String }
        _ = try? await perform("remote.close", Params(session: session), as: EmptyResult.self, timeout: 5)
    }

    /// Tells the waiting agent it can go on, or that nobody is coming.
    func answerHandoff(_ id: String, done: Bool, note: String?) async throws {
        struct Params: Encodable {
            let handoff: String
            let answer: String
            var note: String?
        }
        struct Answered: Decodable { let accepted: Bool }
        _ = try await perform(
            "remote.answer", Params(handoff: id, answer: done ? "done" : "declined", note: note), as: Answered.self
        )
        // Answered here or already elsewhere: either way nobody waits any more.
        handoffs.removeAll { $0.id == id }
    }

    // MARK: - inbound

    /// Everything a socket delivers lands here, in wire order.
    private func handle(_ inbound: Inbound, generation: Int) {
        guard generation == self.generation else { return }
        switch inbound {
        case .event(let frame):
            controllers[frame.sessionId]?.receive(frame)
        case .events(let frames):
            guard let first = frames.first else { return }
            controllers[first.sessionId]?.receiveBatch(frames)
        case .attached(let attached, let op, let tag):
            adopt(snapshot: attached.snapshot, replay: attached.replay, op: op, tag: tag)
        case .sessions(let pushed, let etag):
            if let etag { sessionsETag = etag }
            let listed = pushed
                .filter { !probeSessionIds.contains($0.sessionId) }
                .sorted { $0.createdAt > $1.createdAt }
            if listed != sessions {
                sessions = listed
                scheduleCacheSave()
            }
            loaded = true
        case .projects(let pushed, let etag):
            if let etag { projectsETag = etag }
            if pushed != projects {
                projects = pushed
                scheduleCacheSave()
            }
        case .handoffs(let waiting):
            if waiting != handoffs { handoffs = waiting }
        }
    }

    private func adopt(snapshot: Snapshot, replay: String, op: String, tag: String? = nil) {
        let sessionId = snapshot.sessionId
        if let tag, let pending = controllers.removeValue(forKey: tag) {
            pending.bindCreated(snapshot: snapshot)
            controllers[sessionId] = pending
            if activeSessionId == tag { activeSessionId = sessionId }
            return
        }
        if let existing = controllers[sessionId] {
            existing.apply(snapshot: snapshot, replay: replay)
        } else if op == "session.create" || pendingOpens[sessionId] != nil {
            controllers[sessionId] = SessionController(
                snapshot: snapshot,
                replay: replay,
                from: pendingOpens[sessionId] ?? 0,
                connection: self
            )
        } else {
            // A reattach that raced the thread's release: nobody here is
            // reading it any more, so don't let it keep streaming.
            detach(sessionId)
        }
    }

    /// A status nothing recovers from by itself: messages waiting for the
    /// link would wait forever, so say they weren't delivered.
    private func settle(_ terminal: Status) {
        quietRetry = false
        status = terminal
        handoffs = []
        for controller in controllers.values {
            controller.failUndelivered()
        }
    }

    // MARK: - supervision

    private func isCurrent(_ generation: Int) -> Bool {
        generation == self.generation && !Task.isCancelled
    }

    private func waitingStatus(hadConnection: Bool) -> Status {
        if failures >= Self.offlineAfter { return .offline }
        return hadConnection ? .reconnecting : .connecting
    }

    private func supervise(_ generation: Int) async {
        var hadConnection = false
        var immediateReconnect = false
        while isCurrent(generation) {
            if !quietRetry { status = waitingStatus(hadConnection: hadConnection) }
            do {
                let client = try await KleinClient.connect(
                    urlString: server.url,
                    token: token,
                    fingerprint: server.fingerprint,
                    sink: { [weak self] inbound in
                        self?.handle(inbound, generation: generation)
                    }
                )
                let limit = await client.uploadLimit
                let actions = await client.threadActions
                let modes = await client.permissionModes
                let caps = await client.capabilities
                // stop() can't close a socket it never saw.
                guard isCurrent(generation) else {
                    await client.close()
                    return
                }
                self.client = client
                clientCapabilities = caps
                sendsLinkedFiles = caps.contains(.linkedFiles)
                uploadLimit = limit
                threadActions = actions
                permissionModes = modes
                discoveryUnsupported.removeAll()
                projectsAskedAt = nil
                appearanceAskedAt = nil
                quietRetry = false
                preferImmediateReconnect = false
                let reattaching = controllers.values.filter { !$0.isCreating }
                for controller in reattaching { controller.prepareForReattach() }
                status = .connected
                hadConnection = true
                let connectedAt = Date()
                lastConnectedAt = ContinuousClock.now

                let activeController = activeSessionId
                    .flatMap { controllers[$0] }
                    .flatMap { $0.isCreating ? nil : $0 }
                let backgroundControllers = reattaching.filter { $0 !== activeController }

                // Reattach the visible chat FIRST so its outbox flushes and tokens
                // land ahead of background threads and workspace refresh RPCs.
                if let activeController {
                    await reattach(activeController, over: client)
                }

                let backgroundReattach: Task<Void, Never>? = if !backgroundControllers.isEmpty {
                    Task { [weak self] in
                        guard let self else { return }
                        await withTaskGroup(of: Void.self) { group in
                            for controller in backgroundControllers {
                                group.addTask { [weak self] in
                                    await self?.reattach(controller, over: client)
                                }
                            }
                        }
                    }
                } else {
                    nil
                }

                Task { [weak self] in await self?.refreshRemote() }

                let refresher = Task {
                    if activeController != nil {
                        try? await Task.sleep(for: .milliseconds(150))
                        if Task.isCancelled { return }
                    }
                    await self.refresh()
                }
                await client.waitUntilClosed()
                refresher.cancel()
                backgroundReattach?.cancel()

                guard isCurrent(generation) else { return }
                self.client = nil
                clientCapabilities = []
                if await client.isUnauthorizedClose {
                    if isCurrent(generation) { settle(.revoked) }
                    return
                }
                if preferImmediateReconnect || Date().timeIntervalSince(connectedAt) > 5 {
                    failures = 0
                    immediateReconnect = true
                } else {
                    immediateReconnect = false
                }
                preferImmediateReconnect = false
            } catch KleinClient.ClientError.unauthorized {
                guard isCurrent(generation) else { return }
                settle(.revoked)
                return
            } catch KleinClient.ClientError.certificateMismatch {
                guard isCurrent(generation) else { return }
                settle(.blocked("Certificate doesn’t match the pairing"))
                return
            } catch KleinClient.ClientError.protocolMismatch(let version) {
                guard isCurrent(generation) else { return }
                settle(.incompatible(serverProtocol: version))
                return
            } catch {
                // Unreachable, refused, or timed out: wait and try again.
                immediateReconnect = false
            }

            guard isCurrent(generation) else { return }
            if immediateReconnect {
                immediateReconnect = false
                quietRetry = false
                status = waitingStatus(hadConnection: hadConnection)
                continue
            }
            failures += 1
            // A quiet retry that can't reach the server says so after all.
            quietRetry = false
            status = waitingStatus(hadConnection: hadConnection)
            let delay = min(5.0, 0.15 * pow(2, Double(min(failures - 1, 5))))
            await backoff(delay + Double.random(in: 0...delay / 3))
        }
    }

    /// Sleeps out a retry delay; wake() cuts it short.
    private func backoff(_ seconds: Double) async {
        let sleeper = Task {
            _ = try? await Task.sleep(for: .seconds(seconds))
        }
        backoffTask = sleeper
        await withTaskCancellationHandler {
            await sleeper.value
        } onCancel: {
            sleeper.cancel()
        }
        if backoffTask == sleeper { backoffTask = nil }
    }

    /// Re-subscribes a controller from its cursor. The reply reaches the
    /// controller through handle(_:generation:), ahead of the replayed frames.
    private func reattach(_ controller: SessionController, over client: KleinClient) async {
        struct Params: Encodable {
            let sessionId: String
            let afterSeq: Int
            var cursorOnly: Bool?
            var maxSettledTurns: Int?
        }
        // Released while this reattach waited its turn: leave it released.
        guard controllers[controller.sessionId] === controller else { return }
        let delta = clientCapabilities.contains(.deltaAttach)
        let cursorOnly: Bool? = (delta && controller.lastSeq > 0) ? true : nil
        let maxSettled: Int? = delta ? 25 : nil
        do {
            _ = try await client.request(
                "session.attach",
                Params(
                    sessionId: controller.sessionId,
                    afterSeq: controller.lastSeq,
                    cursorOnly: cursorOnly,
                    maxSettledTurns: maxSettled
                ),
                as: EmptyResult.self,
                attaches: true
            )
        } catch let error as WireError where error.code == "NOT_FOUND" {
            // The server doesn't host it any more (it restarted, or the
            // session was closed and aged out).
            controller.markLost()
            if controllers[controller.sessionId] === controller {
                controllers.removeValue(forKey: controller.sessionId)
            }
        } catch let error as WireError {
            // Transient server failure (e.g. cold resume timed out): keep the
            // controller alive and surface the error instead of marking it lost.
            controller.finishResync(error: error)
        } catch {
            // The link, not the session: drop the socket so the supervisor
            // reconnects and reattaches everything from a clean slate.
            await client.close()
        }
    }
}

/// A full sentence already, unlike a WireError: it opens with the
/// computer's name, which must not be recapitalised.
struct OlderServerError: Error, LocalizedError {
    let serverName: String

    var errorDescription: String? {
        "\(serverName) runs an older klein server without folder browsing. Update it and try again."
    }
}

/// Why a file never left the phone.
enum UploadError: Error, LocalizedError {
    case tooLarge(Int)
    case unreadable

    var errorDescription: String? {
        switch self {
        case .tooLarge(let limit):
            let size = ByteCountFormatter.string(fromByteCount: Int64(limit), countStyle: .memory)
            return "Larger than \(size), the most the computer accepts."
        case .unreadable:
            return "Couldn’t read it on this phone."
        }
    }
}
