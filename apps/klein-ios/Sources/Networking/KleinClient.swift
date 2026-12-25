import CryptoKit
import Foundation

/// What a socket hands its owner, strictly in wire order.
enum Inbound {
    case event(EventFrame)
    /// A server-coalesced batch of events for one session (`t: "evts"`).
    case events([EventFrame])
    /// The reply to session.create / session.resume / session.attach,
    /// surfaced in-band: the server streams a session's frames right behind
    /// that reply, so the snapshot has to land before any of them. `op` names
    /// the request it answers; `tag` pairs an optimistic create with its reply.
    case attached(AttachResult, op: String, tag: String?)
    /// Real-time server-pushed session list update (`t: "sessions"` under `push-sync`).
    case sessions([SessionInfo], etag: String?)
    /// Real-time server-pushed project list update (`t: "projects"` under `push-sync`).
    case projects([ProjectInfo], etag: String?)
    /// Agents waiting for a person at a screen (`t: "remote.handoffs"`).
    case handoffs([RemoteHandoff])
}

/// One WebSocket speaking klein-remote/1: request/response correlation by id,
/// session events delivered to a main-actor sink in arrival order. The socket
/// reports its own death through `waitUntilClosed()` — the connection
/// supervisor treats that as its reconnect signal.
actor KleinClient {
    enum ClientError: Error, LocalizedError {
        case badURL
        case unauthorized
        case certificateMismatch
        case protocolMismatch(Int)
        case closed
        case timedOut

        var errorDescription: String? {
            switch self {
            case .badURL: return "The computer’s address isn’t valid."
            case .unauthorized: return "The computer no longer accepts this phone’s pairing. Pair again."
            case .certificateMismatch: return "The computer’s certificate doesn’t match the pairing."
            case .protocolMismatch(let version): return "The computer runs an incompatible Klein (protocol \(version))."
            case .closed: return "The connection to the computer was lost."
            case .timedOut: return "The computer didn’t answer in time."
            }
        }
    }

    typealias Sink = @MainActor @Sendable (Inbound) -> Void

    static let defaultTimeout: Double = 20
    private static let connectTimeout: Double = 6
    private static let pingInterval: Double = 8
    private static let pongTimeout: Double = 4
    /// URLSession's default is 1 MiB; a long thread's snapshot is bigger, and
    /// an oversized frame fails the socket outright.
    private static let maxMessageBytes = 64 * 1024 * 1024

    /// Retained for the client's lifetime — a deallocated URLSession
    /// invalidates itself and tears down the socket.
    private let session: URLSession
    private let delegate: SocketDelegate
    private let task: URLSessionWebSocketTask
    private let wsURL: URL
    private let authToken: String
    private let sink: Sink
    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()
    private struct AttachRequest {
        let op: String
        let tag: String?
    }

    private struct Delivery: @unchecked Sendable {
        let inbound: Inbound
        let ack: CheckedContinuation<Void, Never>?
    }

    private let closeSignal: AsyncStream<Void>
    private let closeContinuation: AsyncStream<Void>.Continuation
    private let deliveryStream: AsyncStream<Delivery>
    private let deliveryContinuation: AsyncStream<Delivery>.Continuation
    private var nextRequestId = 0
    private var pending: [Int: CheckedContinuation<Data, Error>] = [:]
    /// Requests whose reply attaches this socket to a session, by id.
    private var attachRequests: [Int: AttachRequest] = [:]
    private var bulkInFlight = 0
    private var closed = false
    /// When the last frame came off the socket: a long replay holds every
    /// reply behind it, and frames still landing mean the link is fine.
    private var lastInboundAt = ContinuousClock.now
    /// The biggest upload the server takes, as its hello advertises it.
    private(set) var uploadLimit = Wire.defaultUploadLimit
    /// What the hello said may be done to threads; empty on older servers.
    private(set) var threadActions: Set<ThreadAction> = []
    /// Permission modes the server allows; nil means all modes are allowed.
    private(set) var permissionModes: [String]?
    /// Wire optimizations negotiated with the server via 0-RTT headers / `client.hello`.
    private(set) var capabilities: Set<WireCapability> = []
    /// Latest measured round-trip latency in milliseconds.
    private(set) var latencyMs: Int?
    private var receiveTask: Task<Void, Never>?
    private var deliveryTask: Task<Void, Never>?
    private var pingTask: Task<Void, Never>?

    private static let supportedCapabilities: [WireCapability] = [
        .eventBatch,
        .compactEvents,
        .etag,
        .deltaAttach,
        .httpBlobs,
        .linkedFiles,
        .pushSync,
        .createWithPrompt,
        .warmSession,
        .remoteControl,
    ]
    private static let petIdAllowedChars = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))

    /// The token travels as an `Authorization: Bearer` header on the upgrade
    /// request, never in the URL. With a `fingerprint`, TLS is accepted only
    /// when the server's leaf certificate hashes to it (self-signed pinning).
    static func connect(
        urlString: String,
        token: String,
        fingerprint: String? = nil,
        sink: @escaping Sink
    ) async throws -> KleinClient {
        guard
            let components = URLComponents(string: urlString),
            let url = components.url,
            components.scheme == "ws" || components.scheme == "wss"
        else { throw ClientError.badURL }
        var request = URLRequest(url: url)
        request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        // Older Klein servers require this optional parameter and reject
        // URLSession's bare permessage-deflate offer before authentication.
        request.setValue("permessage-deflate; client_max_window_bits", forHTTPHeaderField: "Sec-WebSocket-Extensions")
        // 0-RTT capability activation: eliminates the extra client.hello RTT on modern servers.
        request.setValue(
            Self.supportedCapabilities.map(\.rawValue).joined(separator: ","),
            forHTTPHeaderField: Wire.capabilitiesHeader
        )
        request.setValue("8", forHTTPHeaderField: Wire.batchWindowHeader)
        let client = KleinClient(request: request, url: url, token: token, fingerprint: fingerprint, sink: sink)
        try await client.handshake()
        return client
    }

    private init(request: URLRequest, url: URL, token: String, fingerprint: String?, sink: @escaping Sink) {
        // Pairing and file transfers should not leave a shared HTTP cache or cookies.
        let configuration = URLSessionConfiguration.ephemeral
        configuration.urlCache = nil
        configuration.waitsForConnectivity = false
        // On a WebSocket this is an idle timer, not only a connect timeout:
        // it has to outlast the gap between keepalives, or a quiet socket is
        // torn down. Connecting is bounded separately in handshake().
        configuration.timeoutIntervalForRequest = 60
        delegate = SocketDelegate(fingerprint: fingerprint)
        session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
        task = session.webSocketTask(with: request)
        task.maximumMessageSize = Self.maxMessageBytes
        wsURL = url
        authToken = token
        self.sink = sink
        (closeSignal, closeContinuation) = AsyncStream.makeStream(of: Void.self)
        (deliveryStream, deliveryContinuation) = AsyncStream.makeStream(of: Delivery.self)
    }

    private func handshake() async throws {
        task.resume()
        // receive() ignores task cancellation, so the deadline cancels the
        // socket itself, which makes the pending receive throw.
        let deadline = Task { [task] in
            try? await Task.sleep(for: .seconds(Self.connectTimeout))
            if !Task.isCancelled { task.cancel(with: .goingAway, reason: nil) }
        }
        defer { deadline.cancel() }
        let first: URLSessionWebSocketTask.Message
        do {
            first = try await task.receive()
        } catch {
            throw await handshakeFailure()
        }
        struct Hello: Decodable {
            let t: String
            let `protocol`: Int
            /// Absent on older servers.
            var maxUploadBytes: Int?
            /// Raw strings: an action this app doesn't know mustn't fail the hello.
            var threadActions: [String]?
            /// Absent when the server allows all permission modes.
            var permissionModes: [String]?
            /// Optional negotiated wire optimization capabilities.
            var capabilities: [String]?
            /// Capabilities already activated at 0-RTT via X-Klein-Capabilities header.
            var activeCapabilities: [String]?
        }
        guard
            let data = Self.data(of: first),
            let hello = try? decoder.decode(Hello.self, from: data),
            hello.t == "hello"
        else {
            throw await handshakeFailure()
        }
        guard hello.protocol == Wire.protocolVersion else {
            task.cancel(with: .goingAway, reason: nil)
            shutDown(with: ClientError.closed)
            throw ClientError.protocolMismatch(hello.protocol)
        }
        if let limit = hello.maxUploadBytes, limit > 0 { uploadLimit = limit }
        threadActions = Set((hello.threadActions ?? []).compactMap(ThreadAction.init(rawValue:)))
        permissionModes = hello.permissionModes
        let stream = deliveryStream
        let sink = self.sink
        deliveryTask = Task { @MainActor in
            for await item in stream {
                sink(item.inbound)
                item.ack?.resume()
            }
        }
        receiveTask = Task { await self.receiveLoop() }
        if let active = hello.activeCapabilities, !active.isEmpty {
            capabilities = Set(active.compactMap(WireCapability.init(rawValue:)))
        } else if let advertised = hello.capabilities, !advertised.isEmpty {
            // Older server without 0-RTT headers: pipeline client.hello without blocking handshake.
            let serverSet = Set(advertised)
            let desired = Self.supportedCapabilities.filter { serverSet.contains($0.rawValue) }
            capabilities = Set(desired)
            Task { await self.negotiateCapabilities(advertised) }
        }
        pingTask = Task { await self.pingLoop() }
    }

    private func negotiateCapabilities(_ advertised: [String]) async {
        let serverSet = Set(advertised)
        let desired = Self.supportedCapabilities.filter { serverSet.contains($0.rawValue) }
        guard !desired.isEmpty else { return }
        struct ClientHelloParams: Encodable {
            let capabilities: [String]
            let batchWindowMs: Int
        }
        struct ClientHelloResult: Decodable {
            let capabilities: [String]
        }
        if let reply = try? await request(
            "client.hello",
            ClientHelloParams(capabilities: desired.map(\.rawValue), batchWindowMs: 8),
            as: ClientHelloResult.self,
            timeout: 5
        ) {
            capabilities = Set(reply.capabilities.compactMap(WireCapability.init(rawValue:)))
        }
    }

    /// Sends one request and waits for its reply, at most `timeout` seconds.
    /// `attaches` marks session.create/resume/attach, whose reply is also
    /// delivered through the sink. `bulk` marks a payload large enough to
    /// hold up the send queue (uploads), which pauses the keepalive verdict.
    func request<P: Encodable, R: Decodable>(
        _ op: String,
        _ params: P,
        as type: R.Type,
        timeout: Double = KleinClient.defaultTimeout,
        attaches: Bool = false,
        attachTag: String? = nil,
        bulk: Bool = false
    ) async throws -> R {
        if closed { throw ClientError.closed }
        nextRequestId += 1
        let id = nextRequestId
        let payload = try encoder.encode(RequestFrame(id: id, op: op, params: params))
        let message = URLSessionWebSocketTask.Message.string(String(decoding: payload, as: UTF8.self))
        if attaches { attachRequests[id] = AttachRequest(op: op, tag: attachTag) }
        if bulk { bulkInFlight += 1 }
        defer { if bulk { bulkInFlight -= 1 } }

        // An attach reply queues behind the replay of the attach before it:
        // while frames keep landing, keep waiting, up to a hard limit. Only
        // session.attach can queue that way; a hung create must still fail.
        let extends = attaches && op == "session.attach"
        let hardDeadline = ContinuousClock.now + .seconds(timeout * 3)
        let deadline = Task { [weak self] in
            try? await Task.sleep(for: .seconds(timeout))
            while extends, !Task.isCancelled, ContinuousClock.now < hardDeadline,
                  await self?.heard(within: Self.pongTimeout) == true {
                try? await Task.sleep(for: .seconds(1))
            }
            if !Task.isCancelled { await self?.fail(id: id, with: ClientError.timedOut) }
        }
        defer { deadline.cancel() }

        let data: Data = try await withCheckedThrowingContinuation { continuation in
            pending[id] = continuation
            task.send(message) { error in
                if let error {
                    Task { await self.fail(id: id, with: error, sent: false) }
                }
            }
        }

        let response = try decoder.decode(ResponseBody<R>.self, from: data)
        if response.ok, let result = response.result { return result }
        if response.ok, let empty = EmptyResult() as? R { return empty }
        throw response.error ?? WireError(code: "INTERNAL", message: "malformed response")
    }

    // MARK: - binary HTTP blobs

    /// Builds an HTTP(S) endpoint URL on the same host/port (and optional proxy
    /// prefix) as the WebSocket, sharing its certificate-pinned `URLSession`.
    private func blobURL(subpath: String, queryItems: [URLQueryItem]? = nil) -> URL? {
        guard var components = URLComponents(url: wsURL, resolvingAgainstBaseURL: false) else { return nil }
        components.scheme = wsURL.scheme == "wss" ? "https" : "http"
        var basePath = components.percentEncodedPath
        if basePath.hasSuffix(Wire.wsPath) {
            basePath.removeLast(Wire.wsPath.count)
        }
        while basePath.hasSuffix("/") { basePath.removeLast() }
        components.percentEncodedPath = basePath + subpath
        components.queryItems = queryItems
        // A plus is left as it is, and read as a space at the other end.
        components.percentEncodedQuery = components.percentEncodedQuery?.replacingOccurrences(of: "+", with: "%2B")
        return components.url
    }

    /// Uploads raw binary bytes via `POST /blobs/upload` when `"http-blobs"` is
    /// negotiated, eliminating +33% base64 bloat and WebSocket head-of-line blocking.
    func uploadBlob(name: String, data: Data) async throws -> String {
        if closed { throw ClientError.closed }
        guard let url = blobURL(subpath: "/blobs/upload", queryItems: [URLQueryItem(name: "name", value: name)]) else {
            throw ClientError.badURL
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 180
        request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        request.setValue(name, forHTTPHeaderField: "X-Klein-Filename")
        let (body, response) = try await session.upload(for: request, from: data)
        guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
            throw ClientError.closed
        }
        struct UploadResult: Decodable { let path: String }
        return try decoder.decode(UploadResult.self, from: body).path
    }

    /// Downloads the file behind an item of a reply's media via
    /// `GET /blobs/media/:id`, straight to disk: a video can be large.
    func downloadMedia(sessionId: String, id: String) async throws -> (file: URL, mime: String?) {
        if closed { throw ClientError.closed }
        guard let url = blobURL(subpath: "/blobs/media/\(id)", queryItems: [URLQueryItem(name: "sessionId", value: sessionId)]) else {
            throw ClientError.badURL
        }
        var request = URLRequest(url: url, timeoutInterval: 60)
        request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
        return try await MediaFiles.download(request, using: session)
    }

    /// Downloads a file on the computer that a reply links to via
    /// `GET /blobs/linked`, or says in the computer's words why not.
    func downloadLinked(sessionId: String, link: String) async throws -> URL {
        if closed { throw ClientError.closed }
        guard let url = blobURL(subpath: "/blobs/linked", queryItems: [
            URLQueryItem(name: "sessionId", value: sessionId), URLQueryItem(name: "link", value: link),
        ]) else { throw ClientError.badURL }
        var request = URLRequest(url: url, timeoutInterval: 60)
        request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
        let (file, response) = try await session.download(for: request)
        guard let status = (response as? HTTPURLResponse)?.statusCode, status != 200 else { return file }
        struct Answer: Decodable { let error: String }
        let said = (try? Data(contentsOf: file)).flatMap { try? decoder.decode(Answer.self, from: $0) }?.error
        try? FileManager.default.removeItem(at: file)
        throw LinkedFiles.Refusal(errorDescription: said.map { $0 == "not found" ? "The computer no longer has this link." : $0.replacingOccurrences(of: "'", with: "’") + "." }
            ?? "The computer couldn’t send it.")
    }

    /// Fetches a raw binary pet sprite sheet via `GET /blobs/pets/:id` when
    /// `"http-blobs"` is negotiated, eliminating +33% base64 overhead.
    func fetchPetSheetBlob(id: String, ifNoneMatch: String? = nil) async throws -> (data: Data?, etag: String?) {
        if closed { throw ClientError.closed }
        guard let encoded = id.addingPercentEncoding(withAllowedCharacters: Self.petIdAllowedChars),
              let url = blobURL(subpath: "/blobs/pets/\(encoded)")
        else {
            throw ClientError.badURL
        }
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = 60
        request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization")
        if let ifNoneMatch {
            request.setValue(ifNoneMatch, forHTTPHeaderField: "If-None-Match")
        }
        let (body, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ClientError.closed }
        if http.statusCode == 304 {
            return (nil, http.value(forHTTPHeaderField: "ETag") ?? ifNoneMatch)
        }
        guard http.statusCode == 200 else { throw ClientError.closed }
        return (body, http.value(forHTTPHeaderField: "ETag"))
    }

    /// True when the server answers a protocol-level ping in time. An upload
    /// in flight delays every reply queued behind it, and so does a long
    /// replay still being applied: both count as alive.
    func probe(timeout: Double) async -> Bool {
        if bulkInFlight > 0 { return !closed }
        let start = ContinuousClock.now
        if (try? await request("ping", EmptyParams(), as: EmptyResult.self, timeout: timeout)) != nil {
            let elapsed = ContinuousClock.now - start
            let ms = Int(elapsed.components.seconds * 1000 + elapsed.components.attoseconds / 1_000_000_000_000_000)
            latencyMs = max(1, ms)
            return true
        }
        return !closed && (bulkInFlight > 0 || heard(within: timeout))
    }

    /// Exchanges a short Tailscale Pair Code (`XXXXX-XXXXX`) over HTTPS with
    /// the host computer, capturing and pinning its TLS leaf certificate SHA-256.
    static func exchangePairCode(_ decoded: TailscaleNet.DecodedPairCode) async throws -> Pairing {
        guard let url = URL(string: "https://\(decoded.ip):\(decoded.port)\(Wire.pairExchangePath)") else {
            throw ClientError.badURL
        }
        var request = URLRequest(url: url)
        request.httpMethod = "POST"
        request.timeoutInterval = 8
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        struct Payload: Encodable { let secret: Int }
        request.httpBody = try JSONEncoder().encode(Payload(secret: decoded.secret))

        let captureDelegate = CertCaptureDelegate()
        let config = URLSessionConfiguration.ephemeral
        config.waitsForConnectivity = false
        let session = URLSession(configuration: config, delegate: captureDelegate, delegateQueue: nil)
        defer { session.invalidateAndCancel() }

        let (body, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw ClientError.closed }
        guard http.statusCode == 200 else {
            struct ErrBody: Decodable { var error: String? }
            let msg = (try? JSONDecoder().decode(ErrBody.self, from: body))?.error
            if let msg, !msg.isEmpty {
                throw WireError(code: "UNAUTHORIZED", message: msg)
            }
            throw http.statusCode == 401 ? ClientError.unauthorized : ClientError.closed
        }
        let exchanged = try JSONDecoder().decode(PairExchangeResponse.self, from: body)
        let capturedFp = captureDelegate.capturedFingerprint
        if let reported = exchanged.fingerprint.flatMap(Pairing.normalizeFingerprint),
           let captured = capturedFp,
           reported != captured {
            throw ClientError.certificateMismatch
        }
        let finalFp = capturedFp ?? exchanged.fingerprint.flatMap(Pairing.normalizeFingerprint)
        guard let pairing = Pairing(
            url: exchanged.url,
            token: exchanged.token,
            name: exchanged.name,
            fingerprint: finalFp
        ) else {
            throw ClientError.badURL
        }
        return pairing
    }

    func close() {
        shutDown(with: ClientError.closed)
        task.cancel(with: .goingAway, reason: nil)
    }

    /// Returns once the socket is dead, or when the calling task is cancelled.
    nonisolated func waitUntilClosed() async {
        for await _ in closeSignal {}
    }

    var isUnauthorizedClose: Bool {
        task.closeCode.rawValue == Wire.closeUnauthorized
            || delegate.closeCode == Wire.closeUnauthorized
    }

    // MARK: - internals

    /// Classifies a failed handshake. The server completes the upgrade and
    /// then closes with 4401 on a bad token; the close code can land a beat
    /// after receive() fails, so give it a moment before calling it "closed".
    private func handshakeFailure() async -> ClientError {
        defer {
            task.cancel(with: .goingAway, reason: nil)
            shutDown(with: ClientError.closed)
        }
        if delegate.pinMismatch { return .certificateMismatch }
        for _ in 0..<6 {
            if isUnauthorizedClose { return .unauthorized }
            if let http = task.response as? HTTPURLResponse, http.statusCode == 401 || http.statusCode == 403 {
                return .unauthorized
            }
            if task.closeCode != .invalid || delegate.closeCode != nil { break }
            try? await Task.sleep(for: .milliseconds(50))
        }
        return isUnauthorizedClose ? .unauthorized : .closed
    }

    private func receiveLoop() async {
        while !closed {
            let message: URLSessionWebSocketTask.Message
            do {
                message = try await task.receive()
            } catch {
                shutDown(with: ClientError.closed)
                return
            }
            lastInboundAt = ContinuousClock.now
            guard let data = Self.data(of: message) else { continue }
            await route(data)
        }
    }

    /// Single-pass frame decode + FIFO delivery stream: `receiveLoop()` never
    /// stalls behind MainActor layout/housekeeping while reading streaming
    /// deltas, and `.attached` replies wait for an in-order barrier so the
    /// controller exists before the caller's continuation resumes.
    private func route(_ data: Data) async {
        guard let envelope = try? decoder.decode(ServerEnvelope.self, from: data) else { return }
        switch envelope {
        case .res(let id):
            // Applied even when the caller already gave up on the reply: the
            // server attached us either way, and its frames are on their way.
            if let req = attachRequests.removeValue(forKey: id),
               let attached = attachResult(in: data, op: req.op) {
                await deliverAndWait(.attached(attached, op: req.op, tag: req.tag))
            }
            pending.removeValue(forKey: id)?.resume(returning: data)
        case .evt(let frame):
            deliveryContinuation.yield(Delivery(inbound: .event(frame), ack: nil))
        case .evts(let batch):
            let frames = batch.toEventFrames()
            if !frames.isEmpty {
                deliveryContinuation.yield(Delivery(inbound: .events(frames), ack: nil))
            }
        case .sessions(let frame):
            deliveryContinuation.yield(Delivery(inbound: .sessions(frame.sessions, etag: frame.etag), ack: nil))
        case .projects(let frame):
            deliveryContinuation.yield(Delivery(inbound: .projects(frame.projects, etag: frame.etag), ack: nil))
        case .handoffs(let frame):
            deliveryContinuation.yield(Delivery(inbound: .handoffs(frame.handoffs), ack: nil))
        case .ignored:
            break
        }
    }

    private func deliverAndWait(_ inbound: Inbound) async {
        guard !closed else { return }
        await withCheckedContinuation { (ack: CheckedContinuation<Void, Never>) in
            switch deliveryContinuation.yield(Delivery(inbound: inbound, ack: ack)) {
            case .enqueued:
                break
            case .dropped, .terminated:
                ack.resume()
            @unknown default:
                ack.resume()
            }
        }
    }

    /// session.attach replies with `{ snapshot, replay }`; create and resume
    /// reply with a bare snapshot, which always means a fresh read model.
    private func attachResult(in data: Data, op: String) -> AttachResult? {
        if op == "session.attach" {
            if let body = try? decoder.decode(ResponseBody<AttachResult>.self, from: data),
               body.ok, let result = body.result {
                return result
            }
            return nil
        }
        if let body = try? decoder.decode(ResponseBody<Snapshot>.self, from: data),
           body.ok, let snapshot = body.result {
            return AttachResult(snapshot: snapshot, replay: "snapshot")
        }
        if let body = try? decoder.decode(ResponseBody<AttachResult>.self, from: data),
           body.ok, let result = body.result {
            return result
        }
        return nil
    }

    /// Keepalive and dead-link detection in one: a half-open socket never
    /// errors on its own, so a ping that goes unanswered closes it.
    private func pingLoop() async {
        while !closed {
            try? await Task.sleep(for: .seconds(Self.pingInterval))
            if closed || Task.isCancelled { return }
            if await probe(timeout: Self.pongTimeout) { continue }
            close()
            return
        }
    }

    private func heard(within seconds: Double) -> Bool {
        ContinuousClock.now - lastInboundAt < .seconds(seconds)
    }

    private func fail(id: Int, with error: Error, sent: Bool = true) {
        if !sent { attachRequests.removeValue(forKey: id) }
        pending.removeValue(forKey: id)?.resume(throwing: error)
    }

    private func shutDown(with error: Error) {
        if closed { return }
        closed = true
        for continuation in pending.values { continuation.resume(throwing: error) }
        pending.removeAll()
        attachRequests.removeAll()
        deliveryContinuation.finish()
        closeContinuation.finish()
        receiveTask?.cancel()
        pingTask?.cancel()
        session.invalidateAndCancel()
    }

    private static func data(of message: URLSessionWebSocketTask.Message) -> Data? {
        switch message {
        case .string(let text): return Data(text.utf8)
        case .data(let data): return data
        @unknown default: return nil
        }
    }
}

/// Session delegate: pins the server's leaf certificate when a fingerprint is
/// known, and records the WebSocket close code as soon as it arrives.
/// Shared by the control socket and an open screen's.
final class SocketDelegate: NSObject, URLSessionWebSocketDelegate {
    private let fingerprint: String?
    private let lock = NSLock()
    private var _pinMismatch = false
    private var _closeCode: Int?

    init(fingerprint: String?) {
        self.fingerprint = fingerprint
    }

    var pinMismatch: Bool {
        lock.lock()
        defer { lock.unlock() }
        return _pinMismatch
    }

    var closeCode: Int? {
        lock.lock()
        defer { lock.unlock() }
        return _closeCode
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard
            challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
            let trust = challenge.protectionSpace.serverTrust
        else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        // No pin (e.g. a wss:// server with a CA-issued cert): system trust.
        guard let fingerprint else {
            completionHandler(.performDefaultHandling, nil)
            return
        }
        guard
            let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
            let leaf = chain.first
        else {
            recordPinMismatch()
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let der = SecCertificateCopyData(leaf) as Data
        let digest = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
        if digest == fingerprint {
            completionHandler(.useCredential, URLCredential(trust: trust))
        } else {
            recordPinMismatch()
            completionHandler(.cancelAuthenticationChallenge, nil)
        }
    }

    func urlSession(
        _ session: URLSession,
        webSocketTask: URLSessionWebSocketTask,
        didCloseWith closeCode: URLSessionWebSocketTask.CloseCode,
        reason: Data?
    ) {
        lock.lock()
        _closeCode = closeCode.rawValue
        lock.unlock()
    }

    private func recordPinMismatch() {
        lock.lock()
        _pinMismatch = true
        lock.unlock()
    }
}

private final class CertCaptureDelegate: NSObject, URLSessionDelegate {
    private let lock = NSLock()
    private var _fingerprint: String?

    var capturedFingerprint: String? {
        lock.lock()
        defer { lock.unlock() }
        return _fingerprint
    }

    func urlSession(
        _ session: URLSession,
        didReceive challenge: URLAuthenticationChallenge,
        completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
    ) {
        guard
            challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
            let trust = challenge.protectionSpace.serverTrust,
            let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate],
            let leaf = chain.first
        else {
            completionHandler(.cancelAuthenticationChallenge, nil)
            return
        }
        let der = SecCertificateCopyData(leaf) as Data
        let digest = SHA256.hash(data: der).map { String(format: "%02x", $0) }.joined()
        lock.lock()
        _fingerprint = digest
        lock.unlock()
        completionHandler(.useCredential, URLCredential(trust: trust))
    }
}

private struct RequestFrame<Params: Encodable>: Encodable {
    var t = "req"
    let id: Int
    let op: String
    let params: Params
}

private struct ResponseBody<Result: Decodable>: Decodable {
    let ok: Bool
    var result: Result?
    var error: WireError?
}

/// Single-pass wire envelope decoder so inbound frames are JSON-parsed once.
private enum ServerEnvelope: Decodable {
    case res(id: Int)
    case evt(EventFrame)
    case evts(EventBatchFrame)
    case sessions(SessionsFrame)
    case projects(ProjectsFrame)
    case handoffs(RemoteHandoffsFrame)
    case ignored

    private enum CodingKeys: String, CodingKey {
        case t, id
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let t = try c.decode(String.self, forKey: .t)
        switch t {
        case "res":
            guard let id = try c.decodeIfPresent(Int.self, forKey: .id) else {
                self = .ignored
                return
            }
            self = .res(id: id)
        case "evt":
            self = .evt(try EventFrame(from: decoder))
        case "evts":
            self = .evts(try EventBatchFrame(from: decoder))
        case "sessions":
            self = .sessions(try SessionsFrame(from: decoder))
        case "projects":
            self = .projects(try ProjectsFrame(from: decoder))
        case "remote.handoffs":
            self = .handoffs(try RemoteHandoffsFrame(from: decoder))
        default:
            self = .ignored
        }
    }
}
