import Foundation

/// Swift mirrors of the klein-remote/1 wire types. Fields the app doesn't
/// render are left out — Codable ignores unknown JSON keys, so these decode
/// against any compatible server.
enum Wire {
    static let protocolVersion = 1
    static let defaultPort = 12199
    static let wsPath = "/ws"
    static let pairExchangePath = "/pair/exchange"
    static let capabilitiesHeader = "X-Klein-Capabilities"
    static let batchWindowHeader = "X-Klein-Batch-Ms"
    static let closeUnauthorized = 4401
    /// The server's upload cap when its hello doesn't say (25 MiB).
    static let defaultUploadLimit = 25 * 1024 * 1024
}

struct WireError: Decodable, Error, LocalizedError {
    let code: String
    /// The server's own wording; match on this, show `errorDescription`.
    let message: String

    var errorDescription: String? {
        if message.hasPrefix("unknown session") { return "This thread no longer exists on the computer." }
        return Self.sentence(message)
    }

    /// Server messages are lowercase fragments ("cwd \"/x\" does not exist"):
    /// capitalize them and close them with a full stop.
    static func sentence(_ text: String) -> String {
        guard let first = text.first else { return text }
        var result = first.uppercased() + text.dropFirst()
        if !result.contains("\n"), let last = result.last, !".!?…:".contains(last) { result += "." }
        return result
    }
}

/// Optional wire protocol capabilities negotiated via `hello.capabilities` + 0-RTT headers / `client.hello`.
enum WireCapability: String, Codable, Hashable, Sendable {
    case eventBatch = "event-batch"
    case compactEvents = "compact-events"
    case etag = "etag"
    case deltaAttach = "delta-attach"
    case httpBlobs = "http-blobs"
    case linkedFiles = "linked-files"
    case pushSync = "push-sync"
    case createWithPrompt = "create-with-prompt"
    case warmSession = "warm-session"
    case remoteControl = "remote-control"
}

/// Thread housekeeping a server offers besides running threads; its hello
/// lists them, and older servers (or apps) that list none offer none.
enum ThreadAction: String, Decodable, Hashable {
    case rename, pin, archive, delete, fork, handoff
}

struct ProviderStatus: Decodable, Identifiable, Hashable {
    let provider: String
    let installed: Bool
    var version: String?
    var authenticated: Bool?

    var id: String { provider }
    var usable: Bool { installed && authenticated != false }
}

struct SessionInfo: Codable, Identifiable, Hashable {
    let sessionId: String
    let provider: String
    let status: String
    var resumable: Bool?
    let createdAt: Double
    var cwd: String?
    /// Stable project id (from desktop workspace or normalized root path), for Codex-style project grouping.
    var projectId: String?
    /// Human-readable project name, for Codex-style project grouping even across worktrees.
    var projectName: String?
    var model: String?
    var permissionMode: String?
    let lastSeq: Int
    /// First prompt of the thread, one line. Absent on older servers.
    var title: String?
    var busy: Bool?
    var pendingPermissions: Int?
    var updatedAt: Double?
    /// Kept at the top of the list. Absent on older servers.
    var pinned: Bool?
    /// Put away: its agent is stopped and the list folds it into Archived.
    var archived: Bool?
    /// A subthread: the thread whose agent started this one. Absent on older servers.
    var startedBy: String?

    var id: String { sessionId }
    var live: Bool { status == "live" }
    var isPinned: Bool { pinned == true }
    var isArchived: Bool { archived == true }
    /// Non-empty title, if the server reported one.
    var displayTitle: String? {
        guard let title = title?.trimmingCharacters(in: .whitespacesAndNewlines), !title.isEmpty else { return nil }
        return title
    }
    /// Most recent activity, falling back to creation on older servers.
    var activityAt: Double { updatedAt ?? createdAt }
}

struct FileChange: Decodable, Hashable {
    let path: String
    let kind: String
    var fromPath: String?
    /// Unified diff, when the provider supplies one.
    var diff: String?
}

struct ChecklistItem: Decodable, Hashable {
    var id: String?
    let text: String
    let status: String
}

struct ToolInvocation: Decodable, Hashable {
    let id: String
    let name: String
    let kind: String
    var title: String?
    /// One-line detail mined like the desktop's toolDetail: the provided
    /// title, else the input's command/path/pattern/query/url.
    var detail: String?
    /// True when the detail came from a `query` input (steers the web verb).
    var isQuery = false

    private enum CodingKeys: String, CodingKey {
        case id, name, kind, title, input
    }

    private struct InputHints: Decodable {
        var command: JSONFragment?
        var cmd: JSONFragment?
        var path: JSONFragment?
        var file_path: JSONFragment?
        var pattern: JSONFragment?
        var query: JSONFragment?
        var url: JSONFragment?
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        name = try c.decode(String.self, forKey: .name)
        kind = try c.decodeIfPresent(String.self, forKey: .kind) ?? "other"
        title = try c.decodeIfPresent(String.self, forKey: .title)
        if let title, !title.isEmpty {
            detail = title
        } else if let plain = try? c.decode(String.self, forKey: .input), !plain.isEmpty {
            detail = plain
        } else if let hints = try? c.decode(InputHints.self, forKey: .input) {
            // Decode only the 7 hint keys instead of materializing huge file
            // write payloads (`content`, `old_string`, `new_string`) into JSONFragment trees.
            let candidates: [(key: String, value: JSONFragment?)] = [
                ("command", hints.command),
                ("cmd", hints.cmd),
                ("path", hints.path),
                ("file_path", hints.file_path),
                ("pattern", hints.pattern),
                ("query", hints.query),
                ("url", hints.url),
            ]
            for (key, fragment) in candidates {
                if let value = fragment?.stringValue, !value.isEmpty {
                    detail = value
                    isQuery = key == "query"
                    break
                }
            }
        }
    }
}

/// Minimal JSON value for digging strings out of untyped tool inputs.
enum JSONFragment: Decodable, Hashable {
    case string(String)
    case number(Double)
    case bool(Bool)
    case null
    case array([JSONFragment])
    case object([String: JSONFragment])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() {
            self = .null
        } else if let value = try? c.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? c.decode(Double.self) {
            self = .number(value)
        } else if let value = try? c.decode(String.self) {
            self = .string(value)
        } else if let value = try? c.decode([JSONFragment].self) {
            self = .array(value)
        } else {
            self = .object(try c.decode([String: JSONFragment].self))
        }
    }

    var stringValue: String? {
        switch self {
        case .string(let value): return value
        case .array(let values):
            let parts = values.compactMap(\.stringValue)
            return parts.isEmpty ? nil : parts.joined(separator: " ")
        default: return nil
        }
    }
}

struct SubagentInfo: Decodable, Hashable {
    let id: String
    var name: String?
    var task: String?
    var background: Bool?
}

struct ErrorInfo: Decodable, Hashable {
    let message: String
    var code: String?
}

struct Usage: Decodable, Hashable {
    var inputTokens: Double?
    var outputTokens: Double?
    var contextUsed: Double?
    var contextWindow: Double?
    var costUSD: Double?
}

/// A picture, video or page that belongs under a reply.
struct ReplyMedia: Decodable, Hashable, Identifiable {
    enum Kind: String, Decodable { case image, video, page }
    enum Location: Equatable {
        /// The paired computer has the file, and gives it out by id.
        case computer
        case web(URL)
    }

    let id: String
    let title: String
    let kind: Kind
    let source: String
    let caption: String
    /// Looked at while the agent worked, not something it chose to show.
    var seen: Bool?
    var width: Double?
    var height: Double?
    var bytes: Int?

    /// Nil for one that can't be placed. The id names a file on the phone too,
    /// so only a real one will do.
    var location: Location? {
        guard let uuid = UUID(uuidString: id), uuid.uuidString.lowercased() == id else { return nil }
        if source == "klein-media://files/\(id)" || (kind == .page && source == "klein-viz://v/\(id)") { return .computer }
        guard kind != .page, let url = URL(string: source), let scheme = url.scheme?.lowercased(),
              scheme == "https" || scheme == "http", url.host?.isEmpty == false, url.user == nil, url.password == nil
        else { return nil }
        return .web(url)
    }

    /// Width over height, when the computer could tell.
    var aspect: Double? {
        guard let width, let height, width > 0, height > 0 else { return nil }
        return width / height
    }

    /// Called something: "Media" is what the desktop puts where nobody said.
    var name: String? { title.isEmpty || title == "Media" ? nil : title }
}

/// The media this app can show. An entry of a kind it doesn't know is left out
/// rather than taking the whole reply with it.
struct ReplyMediaList: Decodable, Hashable {
    let items: [ReplyMedia]

    private struct Entry: Decodable {
        let media: ReplyMedia?
        init(from decoder: Decoder) throws { media = try? ReplyMedia(from: decoder) }
    }

    init(from decoder: Decoder) throws {
        let entries = (try? [Entry](from: decoder)) ?? []
        items = entries.compactMap(\.media).filter { $0.location != nil }
    }
}

struct TurnResult: Decodable, Hashable {
    var media: ReplyMediaList?
    let turnId: String
    let text: String
    let stopReason: String
    /// What stopped the turn when it ended on a limit (e.g. context full).
    var stopDetail: String?
    /// Whether telling the agent to continue can get past that limit.
    var stopContinuable: Bool?
    var usage: Usage?
    var filesChanged: [FileChange]?
}

struct PermissionRequest: Decodable, Identifiable, Hashable {
    let id: String
    let kind: String
    let title: String
    var command: String?
    var cwd: String?
    var changes: [FileChange]?
    var detail: String?
    var preview: String?
    /// What the agent asks when kind is "question".
    var questions: [PermissionQuestion]?
    /// The card is the interaction, so it can't be allowed for the whole session.
    var requiresUserInteraction: Bool?

    /// Only treated as a question card when there is at least one question to
    /// answer; otherwise falls back to Approve/Deny, matching the desktop app.
    var isQuestion: Bool { kind == "question" && !(questions ?? []).isEmpty }
}

struct PermissionQuestion: Decodable, Hashable {
    struct Option: Decodable, Hashable {
        let label: String
        var description: String?
    }

    let id: String
    var header: String?
    let question: String
    var options: [Option]?
    var multiSelect: Bool?
    var allowOther: Bool?
    var secret: Bool?
    var optional: Bool?
    var numeric: String?
}

struct PermissionResponse: Encodable {
    let behavior: String
    var scope: String?
    var message: String?
    var answers: [String: [String]]?
}

/// The computer lists its projects in its own order (its sidebar's).
struct ProjectInfo: Codable, Identifiable, Hashable {
    let name: String
    let path: String
    /// The `projectId` its threads carry. Absent on older servers.
    var projectId: String?
    var pinned: Bool?

    private enum CodingKeys: String, CodingKey {
        case name, path, pinned
        case projectId = "id"
    }

    var id: String { path }
}

/// One subfolder in an fs.list reply; files are never listed.
struct DirectoryEntry: Decodable, Identifiable, Hashable {
    let name: String
    let path: String
    /// Contains a `.git` entry.
    var repo: Bool?

    var id: String { path }
}

struct DirectoryListing: Decodable {
    /// Nil for the top of a restricted server, whose entries are its projects.
    let path: String?
    /// Where "up" leads; nil at the top.
    let parent: String?
    /// The server only lets agents work inside its projects.
    let restricted: Bool
    /// On a restricted server, the project folder that contains `path`.
    var root: String?
    var home: String?
    let entries: [DirectoryEntry]
    var truncated: Bool?
}

struct ModelInfo: Decodable, Identifiable, Hashable {
    let id: String
    var displayName: String?
    var description: String?
    /// Upstream provider namespace when one backend exposes multiple vendors.
    var provider: String?
    /// The model an alias runs: Claude's "opus" starts as "claude-opus-…",
    /// which is what session.started reports.
    var resolvedId: String?
    var isDefault: Bool?
    var hidden: Bool?
    var status: String?
    var reasoningEfforts: [String]?
    var defaultReasoningEffort: String?
    var contextWindow: Double?

    var label: String { ModelList.modelName(self) }
}

extension Array where Element == ModelInfo {
    /// The listed model a reported id names: by id, else by the id an alias
    /// resolves to, else by display name.
    func named(_ id: String) -> ModelInfo? {
        first { $0.id == id }
            ?? first { $0.resolvedId == id }
            ?? first { $0.displayName == id || $0.label == id }
    }
}

struct SteeredTurn: Decodable, Hashable {
    let turnId: String
    var input: QueuedTurn.UserInputText?
}

struct ContextHandoff: Decodable, Hashable {
    let from: String
    let to: String
    /// Live switches include the new settings. Historical dividers need only the route.
    var capabilities: Snapshot.Capabilities?
    var permissionMode: String?
    var model: String?
}

struct SettledTurn: Decodable, Hashable {
    let turnId: String
    let outcome: String
    var handoff: ContextHandoff?
    var input: QueuedTurn.UserInputText?
    var steered: [SteeredTurn]?
    var result: TurnResult?
    var error: ErrorInfo?
}

struct QueuedTurn: Decodable, Hashable {
    let turnId: String
    let input: UserInputText

    /// `string | UserInputPart[]` on the wire; the app only shows the text,
    /// with each attachment on its own line the way the phone sends it.
    struct UserInputText: Decodable, Hashable {
        let text: String

        /// "📎 name" for an attached file. The server prefixes the uploads it
        /// stores with eight hex digits; the name the user picked is the rest.
        /// Splits on both separators: the server may run on Windows.
        static func attachmentLine(_ path: String) -> String {
            let parts = path.split(whereSeparator: { $0 == "/" || $0 == "\\" })
            let folder = parts.dropLast().last.map(String.init) ?? ""
            var name = parts.last.map(String.init) ?? path
            if folder.hasPrefix("klein-uploads-"),
               let prefix = name.range(of: "^[0-9a-f]{8}-", options: .regularExpression),
               prefix.upperBound < name.endIndex {
                name.removeSubrange(prefix)
            }
            return "📎 \(name)"
        }

        init(from decoder: Decoder) throws {
            let container = try decoder.singleValueContainer()
            if let plain = try? container.decode(String.self) {
                text = plain
                return
            }
            struct Part: Decodable {
                let type: String
                var text: String?
                var path: String?
            }
            let parts = (try? container.decode([Part].self)) ?? []
            text = parts
                .compactMap { part in part.text ?? part.path.map(Self.attachmentLine) }
                .filter { !$0.isEmpty }
                .joined(separator: "\n")
        }
    }
}

struct Snapshot: Decodable {
    /// What the provider can do; only what the app adapts to is read.
    struct Capabilities: Decodable, Hashable {
        /// "none" when the provider ignores a reasoning effort.
        var reasoningControls: String?
        /// "none" when permission modes can't be switched.
        var permissionModes: String?
        /// "none" when model can't be switched mid-session.
        var midSessionModelChange: String?
        /// "native" when queued prompts steer mid-turn; "emulated" stops the turn first.
        var steering: String?
        var fileInput: String?
        var imageInput: String?
    }

    let sessionId: String
    let provider: String
    var capabilities: Capabilities?
    var nativeSessionId: String?
    var model: String?
    /// The session's permission mode. Absent on older servers.
    var permissionMode: String?
    let live: Bool
    let seq: Int
    var usage: Usage?
    var activeTurnId: String?
    var activeTurnInput: QueuedTurn.UserInputText?
    /// Prompts steered into the running turn, in order.
    var activeTurnSteers: [SteeredTurn]?
    /// When the running turn started, ms since epoch. Absent on older servers.
    var activeTurnStartedAt: Double?
    var queuedTurns: [QueuedTurn]?
    var pendingPermissions: [PermissionRequest]?
    var settledTurns: [SettledTurn]?
}

struct AttachResult: Decodable {
    let snapshot: Snapshot
    let replay: String
    var snapshotTrimmed: Bool?
}

struct SessionList: Decodable {
    let sessions: [SessionInfo]
    var etag: String?
    var notModified: Bool?
}

/// Real-time server-pushed session list update (`t: "sessions"` under `push-sync`).
struct SessionsFrame: Decodable {
    let sessions: [SessionInfo]
    var etag: String?
}

/// Real-time server-pushed project list update (`t: "projects"` under `push-sync`).
struct ProjectsFrame: Decodable {
    let projects: [ProjectInfo]
    var etag: String?
}

/// Response returned by `POST /pair/exchange` when exchanging a short Tailscale Pair Code.
struct PairExchangeResponse: Decodable {
    let name: String
    let url: String
    let token: String
    var fingerprint: String?
}

/// Tailscale host validation + Crockford Base32 Pair Code decoder (bit-identical to `@klein-kit/protocol`).
enum TailscaleNet {
    private static let alphabet = Array("0123456789ABCDEFGHJKMNPQRSTVWXYZ")
    private static let decodeMap: [Character: UInt64] = {
        var map: [Character: UInt64] = [:]
        for (i, ch) in alphabet.enumerated() { map[ch] = UInt64(i) }
        map["O"] = 0
        map["I"] = 1
        map["L"] = 1
        return map
    }()

    /// True for Tailscale IPv4 CGNAT (100.64.0.0/10), Tailscale IPv6 ULA (fd7a:115c:a1e0::/48), or `*.ts.net`.
    static func isTailscaleHost(_ raw: String) -> Bool {
        let host = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            .lowercased()
        if host.hasPrefix("fd7a:115c:a1e0:") { return true }
        let trimmedDot = host.hasSuffix(".") ? String(host.dropLast()) : host
        if trimmedDot.hasSuffix(".ts.net") && trimmedDot.count > 7 { return true }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 4,
              let a = Int(parts[0]), a == 100,
              let b = Int(parts[1]), (64...127).contains(b),
              let c = Int(parts[2]), (0...255).contains(c),
              let d = Int(parts[3]), (0...255).contains(d)
        else { return false }
        return true
    }

    static func isLoopbackHost(_ raw: String) -> Bool {
        let host = raw.trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
            .lowercased()
        return host == "localhost" || host == "127.0.0.1" || host == "::1" || host.hasPrefix("127.")
    }

    struct DecodedPairCode: Equatable {
        let ip: String
        let port: Int
        let secret: Int
        let formatted: String
    }

    private static func crc4(_ value: UInt64, bitCount: Int) -> UInt64 {
        var rem: UInt64 = 0
        for i in stride(from: bitCount - 1, through: 0, by: -1) {
            let bit = (value >> UInt64(i)) & 1
            rem = ((rem << 1) | bit) & 0x1F
            if (rem & 0x10) != 0 { rem ^= 0x13 }
        }
        for _ in 0..<4 {
            rem = (rem << 1) & 0x1F
            if (rem & 0x10) != 0 { rem ^= 0x13 }
        }
        return rem & 0x0F
    }

    private static func crc5(high: UInt64, low: UInt64, bitCount: Int) -> UInt64 {
        // bitCount = 60 fits cleanly inside UInt64!
        _ = high
        var rem: UInt64 = 0
        for i in stride(from: bitCount - 1, through: 0, by: -1) {
            let bit = (low >> UInt64(i)) & 1
            rem = ((rem << 1) | bit) & 0x3F
            if (rem & 0x20) != 0 { rem ^= 0x25 }
        }
        for _ in 0..<5 {
            rem = (rem << 1) & 0x3F
            if (rem & 0x20) != 0 { rem ^= 0x25 }
        }
        return rem & 0x1F
    }

    static func decodePairCode(_ input: String) -> DecodedPairCode? {
        var s = input.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        if s.hasPrefix("KLEIN-") || s.hasPrefix("KLEIN:") || s.hasPrefix("KLEIN ") {
            s = String(s.dropFirst(6))
        }
        let clean = s.filter { $0 != "-" && !$0.isWhitespace }
        guard clean.count == 10 || clean.count == 13 else { return nil }
        if clean.count == 10 {
            var full: UInt64 = 0
            for ch in clean {
                guard let digit = decodeMap[ch] else { return nil }
                full = (full << 5) | digit
            }
            let payload = full >> 4
            let check = full & 0x0F
            guard ((payload >> 45) & 1) == 0, crc4(payload, bitCount: 46) == check else { return nil }
            let ipOffset = (payload >> 23) & 0x3F_FFFF
            let secret = Int(payload & 0x7F_FFFF)
            let ip = "100.\(((ipOffset >> 16) & 0x3F) + 64).\((ipOffset >> 8) & 0xFF).\(ipOffset & 0xFF)"
            let formatted = "\(clean.prefix(5))-\(clean.suffix(5))"
            return DecodedPairCode(ip: ip, port: Wire.defaultPort, secret: secret, formatted: formatted)
        } else {
            // 13 chars = 65 bits: split top 60 payload bits and bottom 5 checksum bits.
            var payload: UInt64 = 0
            let chars = Array(clean)
            for i in 0..<12 {
                guard let digit = decodeMap[chars[i]] else { return nil }
                payload = (payload << 5) | digit
            }
            guard let check = decodeMap[chars[12]] else { return nil }
            guard ((payload >> 59) & 1) == 1, crc5(high: 0, low: payload, bitCount: 60) == check else { return nil }
            let ipOffset = (payload >> 37) & 0x3F_FFFF
            let port = Int((payload >> 21) & 0xFFFF)
            guard port >= 1 else { return nil }
            let secret = Int(payload & 0x1F_FFFF)
            let ip = "100.\(((ipOffset >> 16) & 0x3F) + 64).\((ipOffset >> 8) & 0xFF).\(ipOffset & 0xFF)"
            let formatted = "\(String(chars[0..<5]))-\(String(chars[5..<9]))-\(String(chars[9..<13]))"
            return DecodedPairCode(ip: ip, port: port, secret: secret, formatted: formatted)
        }
    }
}

struct DetectResult: Decodable {
    let statuses: [ProviderStatus]
}

struct PromptResult: Decodable {
    let turnId: String
    var deduped: Bool?
}

/// Lightweight response projection when the full Snapshot was already adopted in-band.
struct SessionIdResult: Decodable {
    let sessionId: String
}

/// `string | UserInputPart[]` on the wire for `prompt`, `session.handoff`, and `session.create.initialPrompt`.
enum WireUserInput: Encodable, Sendable {
    struct Part: Encodable, Sendable {
        let type: String
        var text: String?
        var path: String?
    }

    case text(String)
    case parts([Part])

    static func make(text: String, attachments: [String]) -> WireUserInput {
        guard !attachments.isEmpty else { return .text(text) }
        var parts: [Part] = []
        if !text.isEmpty { parts.append(.init(type: "text", text: text)) }
        for path in attachments {
            let isImage = ["png", "jpg", "jpeg", "gif", "webp", "heic"]
                .contains((path as NSString).pathExtension.lowercased())
            parts.append(.init(type: isImage ? "image" : "file", path: path))
        }
        return .parts(parts)
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .text(let text): try container.encode(text)
        case .parts(let parts): try container.encode(parts)
        }
    }
}

struct WireTurnOptions: Encodable, Sendable {
    var reasoningEffort: String?
    var clearReasoningEffort = false

    private enum CodingKeys: String, CodingKey {
        case reasoningEffort
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        if clearReasoningEffort {
            try container.encodeNil(forKey: .reasoningEffort)
        } else if let reasoningEffort {
            try container.encode(reasoningEffort, forKey: .reasoningEffort)
        }
    }
}

/// Optional first turn carried on `session.create` / `session.resume` when `"create-with-prompt"` is negotiated.
struct InitialPrompt: Encodable, Sendable {
    let turnId: String
    let input: WireUserInput
    var options: WireTurnOptions?
}

struct EmptyResult: Decodable {}

struct EmptyParams: Encodable {}

// MARK: - remote server settings & MCP

struct DesktopRemoteSettings: Codable, Equatable {
    var theme: String
    var colorTheme: String
    var petId: String
    var defaultMode: String
    var defaultEffort: String?
    var notifications: Bool
    var notificationStyle: String?
    var composerVimMode: Bool
    var checkpoints: Bool
    var worktreeByDefault: Bool
    var generatedTitles: Bool
    var computerEnabled: Bool
}

struct ServerSettings: Decodable, Equatable {
    let kind: String
    var permissionModes: [String]?
    var idleSessionTimeoutMs: Double?
    var retainClosedMs: Double?
    var maxUploadBytes: Int?
    var attachAllowHosts: [String]?
    var desktop: DesktopRemoteSettings?

    var isDesktop: Bool { kind == "desktop" }
}

/// Optional patch value that distinguishes "omitted" from explicit JSON `null`.
enum PatchValue<Value: Encodable>: Encodable {
    case value(Value)
    case null

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .value(let value): try container.encode(value)
        case .null: try container.encodeNil()
        }
    }
}

struct DesktopRemoteSettingsPatch: Encodable {
    var theme: String?
    var colorTheme: String?
    var petId: String?
    var defaultMode: String?
    var defaultEffort: PatchValue<String>?
    var notifications: Bool?
    var notificationStyle: String?
    var composerVimMode: Bool?
    var checkpoints: Bool?
    var worktreeByDefault: Bool?
    var generatedTitles: Bool?
    var computerEnabled: Bool?
}

struct ServerSettingsPatch: Encodable {
    var permissionModes: PatchValue<[String]>?
    var idleSessionTimeoutMs: Double?
    var retainClosedMs: Double?
    var maxUploadBytes: Int?
    var attachAllowHosts: [String]?
    var desktop: DesktopRemoteSettingsPatch?
}

struct McpKeyInfo: Decodable, Identifiable, Equatable {
    let id: String
    let name: String
    let prefix: String
    let maxMode: String
    let createdAt: Double
    var lastUsedAt: Double?
}

struct McpStatus: Decodable, Equatable {
    let enabled: Bool
    let url: String
    var publicUrl: String?
    var certFingerprint: String?
    let keys: [McpKeyInfo]
}

struct McpKeyCreated: Decodable {
    let key: McpKeyInfo
    let secret: String
    let status: McpStatus
}
