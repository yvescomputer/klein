import Foundation

/// Swift mirrors of klein-kit/packages/protocol/src/remote.ts: operating a computer's
/// real screen from this phone. Kept free of UIKit for Tests/ComponentChecks.
enum RemoteWire {
    static let path = "/remote"
    static let selfComputer = "self"
    /// Longest `text`, in UTF-16 units.
    static let textLimit = 4096
}

struct RemoteComputer: Decodable, Hashable {
    let id: String
    let name: String
    /// Its certificate's SHA-256: the same computer whichever way it is reached.
    var host: String?
    var platform: String?
    let available: Bool
    var unavailable: String?
    /// What to do about it, in the computer's own words.
    var message: String?
    var locked: Bool?

    /// When the computer didn't say.
    var plainReason: String {
        switch unavailable {
        case "off": return "Remote control is off there. Turn it on in Klein on \(name), under Settings."
        case "permission": return "Klein needs permission to see its screen. Open Klein on \(name) to allow it."
        case "no-screen": return "Nobody is signed in to a screen there."
        case "offline": return "It isn’t connected right now."
        default: return "Its screen can’t be opened from here."
        }
    }

    /// What is left of a name once its spelling is ignored.
    static func key(_ name: String) -> String {
        var name = name.lowercased()
        if name.hasSuffix(".local") { name.removeLast(6) }
        return String(name.filter { $0.isLetter || $0.isNumber })
    }
}

struct RemoteHandoff: Decodable, Hashable, Identifiable {
    let id: String
    var sessionId: String?
    var chatTitle: String?
    let computer: String
    let computerName: String
    let reason: String
    let target: String
    let createdAt: Double
    var active: Bool?
}

/// A list where one entry this app can't read costs only that entry.
struct Readable<Item: Decodable>: Decodable {
    let items: [Item]

    private struct Entry: Decodable {
        let item: Item?
        init(from decoder: Decoder) { item = try? Item(from: decoder) }
    }

    init(from decoder: Decoder) throws {
        items = try [Entry](from: decoder).compactMap(\.item)
    }
}

struct RemoteListing: Decodable {
    let computers: [RemoteComputer]
    let handoffs: [RemoteHandoff]

    private enum CodingKeys: CodingKey { case computers, handoffs }

    init(from decoder: Decoder) throws {
        let fields = try decoder.container(keyedBy: CodingKeys.self)
        computers = try fields.decode(Readable<RemoteComputer>.self, forKey: .computers).items
        handoffs = try fields.decode(Readable<RemoteHandoff>.self, forKey: .handoffs).items
    }
}

struct RemoteHandoffsFrame: Decodable {
    let handoffs: [RemoteHandoff]

    private enum CodingKeys: CodingKey { case handoffs }

    init(from decoder: Decoder) throws {
        handoffs = try decoder.container(keyedBy: CodingKeys.self)
            .decode(Readable<RemoteHandoff>.self, forKey: .handoffs).items
    }
}

/// How often a screen may come and go at once before Klein stops asking for it.
struct ScreenRetries {
    private var shownAt: Double?
    private var failures = 0

    mutating func shown(at now: Double) { shownAt = now }

    /// The wait before asking again, or nil to stop. One that stayed up counts as working.
    mutating func lost(at now: Double) -> Double? {
        if let shownAt, now - shownAt >= 10 { failures = 0 }
        shownAt = nil
        failures += 1
        return failures > 8 ? nil : failures == 1 ? 0 : min(0.5 * pow(1.8, Double(failures - 2)), 5)
    }
}

struct RemoteOpened: Decodable {
    let session: String
    let ticket: String
    let computer: RemoteComputer
    var handoff: RemoteHandoff?
}

struct RemoteDisplay: Decodable, Hashable, Identifiable {
    let id: String
    let name: String
    /// Points.
    let width: Double
    let height: Double
    let scale: Double
    let primary: Bool
}

enum RemoteButton: String {
    case left, right, middle
}

enum RemoteScrollPhase: String {
    case begin, change, end, momentum
    case momentumEnd = "momentum-end"
}

/// Client to host. Positions are fractions of the display from its top left.
enum RemoteMessage: Equatable {
    case ack(UInt32)
    case ping(at: Double)
    case view(width: Int, height: Int, fps: Int)
    case display(String)
    case pause, resume, refresh, release, wake, lock
    case move(x: Double, y: Double)
    case button(RemoteButton, down: Bool, x: Double, y: Double, clicks: Int)
    case scroll(dx: Double, dy: Double, phase: RemoteScrollPhase?)
    case key(String, down: Bool)
    case text(id: Int, String, enter: Bool, secret: Bool)
    case unlock(id: Int, password: String)

    /// What a view-only session may still say.
    var isViewing: Bool {
        switch self {
        case .ack, .ping, .view, .display, .pause, .resume, .refresh: return true
        default: return false
        }
    }

    var json: String {
        var fields: [String: Any]
        switch self {
        case .ack(let seq): fields = ["t": "ack", "seq": seq]
        case .ping(let at): fields = ["t": "ping", "at": at]
        case .view(let width, let height, let fps):
            fields = ["t": "view", "width": width, "height": height, "fps": fps]
        case .display(let id): fields = ["t": "display", "id": id]
        case .pause: fields = ["t": "pause"]
        case .resume: fields = ["t": "resume"]
        case .refresh: fields = ["t": "refresh"]
        case .release: fields = ["t": "release"]
        case .wake: fields = ["t": "wake"]
        case .lock: fields = ["t": "lock"]
        case .move(let x, let y): fields = ["t": "move", "x": x, "y": y]
        case .button(let button, let down, let x, let y, let clicks):
            fields = ["t": "button", "button": button.rawValue, "down": down, "x": x, "y": y, "clicks": clicks]
        case .scroll(let dx, let dy, let phase):
            fields = ["t": "scroll", "dx": dx, "dy": dy]
            if let phase { fields["phase"] = phase.rawValue }
        case .key(let code, let down): fields = ["t": "key", "code": code, "down": down]
        case .text(let id, let text, let enter, let secret):
            fields = ["t": "text", "id": id, "text": text]
            if enter { fields["enter"] = true }
            if secret { fields["secret"] = true }
        case .unlock(let id, let password): fields = ["t": "unlock", "id": id, "password": password]
        }
        guard let data = try? JSONSerialization.data(withJSONObject: fields) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }
}

/// Host to client. Unknown messages decode as `.unknown` and are ignored.
enum RemoteEvent: Decodable, Equatable {
    struct Hello: Decodable, Equatable {
        let session: String
        let platform: String
        let displays: [RemoteDisplay]
        let display: String
        let locked: Bool
        let viewOnly: Bool
        let cursor: Bool
    }

    struct CursorImage: Decodable, Equatable {
        let id: String
        let png: String
        let width: Double
        let height: Double
        let hotX: Double
        let hotY: Double
    }

    case hello(Hello)
    case displays([RemoteDisplay], current: String)
    /// `secure` is nil from a computer that can't tell.
    case state(locked: Bool, secure: Bool?, asleep: Bool)
    case cursor(x: Double, y: Double, visible: Bool, image: String?)
    case cursorImage(CursorImage)
    case typed(id: Int, ok: Bool, message: String?)
    case unlocked(id: Int, ok: Bool, message: String?)
    case pong(at: Double)
    case stalled(String?)
    case end(reason: String, message: String?)
    case unknown

    private enum Key: String, CodingKey {
        case t, displays, display, locked, secure, asleep, x, y, visible, image, id, ok, message, at, reason
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        switch try c.decode(String.self, forKey: .t) {
        case "hello": self = .hello(try Hello(from: decoder))
        case "displays":
            self = .displays(try c.decode([RemoteDisplay].self, forKey: .displays),
                             current: try c.decode(String.self, forKey: .display))
        case "state":
            self = .state(locked: try c.decode(Bool.self, forKey: .locked),
                          secure: try c.decodeIfPresent(Bool.self, forKey: .secure),
                          asleep: try c.decodeIfPresent(Bool.self, forKey: .asleep) ?? false)
        case "cursor":
            self = .cursor(x: try c.decode(Double.self, forKey: .x), y: try c.decode(Double.self, forKey: .y),
                           visible: try c.decode(Bool.self, forKey: .visible),
                           image: try c.decodeIfPresent(String.self, forKey: .image))
        case "cursor-image": self = .cursorImage(try CursorImage(from: decoder))
        case "typed":
            self = .typed(id: try c.decode(Int.self, forKey: .id), ok: try c.decode(Bool.self, forKey: .ok),
                          message: try c.decodeIfPresent(String.self, forKey: .message))
        case "unlocked":
            self = .unlocked(id: try c.decode(Int.self, forKey: .id), ok: try c.decode(Bool.self, forKey: .ok),
                             message: try c.decodeIfPresent(String.self, forKey: .message))
        case "pong": self = .pong(at: try c.decode(Double.self, forKey: .at))
        case "stalled": self = .stalled(try c.decodeIfPresent(String.self, forKey: .message))
        case "end":
            self = .end(reason: try c.decode(String.self, forKey: .reason),
                        message: try c.decodeIfPresent(String.self, forKey: .message))
        default: self = .unknown
        }
    }
}

/// A binary frame: sixteen bytes of header, then one H.264 access unit in Annex B.
struct RemoteVideoFrame {
    let seq: UInt32
    let keyframe: Bool
    let width: Int
    let height: Int
    let data: Data

    init?(_ bytes: Data) {
        guard bytes.count > 16 else { return nil }
        let header = [UInt8](bytes.prefix(16))
        guard header[0] == 1, header[2] == 0 else { return nil }
        func word(_ at: Int) -> UInt32 { header[at..<at + 4].reduce(0) { $0 << 8 | UInt32($1) } }
        seq = word(4)
        keyframe = header[1] & 1 != 0
        width = Int(header[12]) << 8 | Int(header[13])
        height = Int(header[14]) << 8 | Int(header[15])
        data = bytes.dropFirst(16)
    }
}

/// H.264 as the wire carries it (start codes) to what CoreMedia takes (lengths).
struct AnnexB {
    var sps: Data?
    var pps: Data?
    /// The picture's units, each behind its four-byte length.
    var sample = Data()

    init(_ data: Data) {
        data.withUnsafeBytes { (raw: UnsafeRawBufferPointer) in
            let bytes = raw.bindMemory(to: UInt8.self)
            guard let base = bytes.baseAddress else { return }
            sample.reserveCapacity(bytes.count + 16)
            for unit in Self.units(bytes) {
                let body = UnsafeBufferPointer(start: base + unit.lowerBound, count: unit.count)
                switch body[0] & 0x1f {
                case 7: sps = Data(body)
                case 8: pps = Data(body)
                case 9: break // access unit delimiter
                default:
                    withUnsafeBytes(of: UInt32(unit.count).bigEndian) { sample.append(contentsOf: $0) }
                    sample.append(body)
                }
            }
        }
    }

    /// The ranges between start codes. memchr skips to each candidate, so a
    /// large keyframe costs next to nothing.
    private static func units(_ bytes: UnsafeBufferPointer<UInt8>) -> [Range<Int>] {
        guard let base = bytes.baseAddress else { return [] }
        let count = bytes.count
        var units: [Range<Int>] = []
        var start: Int?
        var at = 2
        while at < count, let hit = memchr(base + at, 1, count - at) {
            let one = base.distance(to: hit.assumingMemoryBound(to: UInt8.self))
            at = one + 1
            guard bytes[one - 1] == 0, bytes[one - 2] == 0 else { continue }
            if let start { close(start, one - 2, bytes, &units) }
            start = one + 1
            at = one + 3
        }
        if let start { close(start, count, bytes, &units) }
        return units
    }

    /// Zeros before the next start code are padding, never part of a unit.
    private static func close(_ start: Int, _ end: Int, _ bytes: UnsafeBufferPointer<UInt8>, _ units: inout [Range<Int>]) {
        var end = end
        while end > start, bytes[end - 1] == 0 { end -= 1 }
        if end > start { units.append(start..<end) }
    }
}
