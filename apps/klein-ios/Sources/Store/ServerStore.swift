import Foundation
import Security

/// A pairing payload scanned from a QR code or opened as a deep link:
/// `klein://connect?url=wss://…&token=…&fp=…&name=…`
///
/// `fp` is the lowercase hex SHA-256 of the server's leaf certificate (DER),
/// pinned for `wss://` servers with self-signed certs. Legacy `ws://` pairings
/// carry no fingerprint and stay unencrypted.
struct Pairing: Equatable {
    let url: String
    let token: String
    let name: String
    let fingerprint: String?

    /// Direct memberwise initializer (used after exchanging a Tailscale Pair Code).
    init?(url: String, token: String, name: String, fingerprint: String?) {
        guard
            !token.isEmpty,
            let server = URLComponents(string: url),
            let scheme = server.scheme?.lowercased(), scheme == "ws" || scheme == "wss",
            let host = server.host,
            TailscaleNet.isTailscaleHost(host) || TailscaleNet.isLoopbackHost(host)
        else { return nil }
        if let fingerprint {
            guard scheme == "wss", let normalized = Self.normalizeFingerprint(fingerprint) else { return nil }
            self.fingerprint = normalized
        } else {
            self.fingerprint = nil
        }
        self.url = url
        self.token = token
        self.name = name.isEmpty ? host : name
    }

    init?(string: String) {
        guard
            let components = URLComponents(string: string),
            components.scheme == "klein",
            components.host == "connect",
            let items = components.queryItems,
            let rawURL = items.first(where: { $0.name == "url" })?.value, !rawURL.isEmpty,
            let token = items.first(where: { $0.name == "token" })?.value, !token.isEmpty,
            var server = URLComponents(string: rawURL),
            let scheme = server.scheme?.lowercased(), scheme == "ws" || scheme == "wss",
            let host = server.host,
            TailscaleNet.isTailscaleHost(host) || TailscaleNet.isLoopbackHost(host)
        else { return nil }

        // Accept `fp` on the pairing link itself, or tucked into the server URL.
        var rawFingerprint = items.first(where: { $0.name == "fp" })?.value
        if let inner = server.queryItems, inner.contains(where: { $0.name == "fp" }) {
            if rawFingerprint == nil {
                rawFingerprint = inner.first(where: { $0.name == "fp" })?.value
            }
            let rest = inner.filter { $0.name != "fp" }
            server.queryItems = rest.isEmpty ? nil : rest
        }

        var fingerprint: String?
        if let rawFingerprint, !rawFingerprint.isEmpty {
            guard let normalized = Self.normalizeFingerprint(rawFingerprint) else { return nil }
            fingerprint = normalized
        }
        // A pinned certificate only means something over TLS.
        if fingerprint != nil && scheme != "wss" { return nil }

        guard let serverURL = server.string else { return nil }
        self.url = serverURL
        self.token = token
        self.fingerprint = fingerprint
        let name = items.first(where: { $0.name == "name" })?.value ?? ""
        self.name = name.isEmpty ? (server.host ?? "Computer") : name
    }

    /// Lowercase 64-char hex, tolerating colons and uppercase; nil when invalid.
    static func normalizeFingerprint(_ raw: String) -> String? {
        let hex = raw.replacingOccurrences(of: ":", with: "").lowercased()
        guard hex.count == 64, hex.allSatisfy({ $0.isHexDigit }) else { return nil }
        return hex
    }
}

struct PairedServer: Identifiable, Codable, Hashable {
    let id: UUID
    var name: String
    var url: String
    /// Pinned leaf-certificate SHA-256 (lowercase hex). Absent on legacy pairings.
    var fingerprint: String?

    /// False for legacy `ws://` pairings — traffic and token travel in the clear.
    var isEncrypted: Bool {
        URLComponents(string: url)?.scheme?.lowercased() == "wss"
    }
}

/// Paired servers: metadata in UserDefaults, tokens in the Keychain — pairing
/// survives relaunches, reinstalls keep tokens out of backups of plain prefs.
final class ServerStore {
    enum StoreError: Error, LocalizedError {
        case keychain(OSStatus)

        var errorDescription: String? {
            switch self {
            case .keychain(let status):
                let detail = SecCopyErrorMessageString(status, nil) as String? ?? "OSStatus \(status)"
                return "Couldn’t save the pairing to the Keychain: \(detail)"
            }
        }
    }

    static let shared = ServerStore()

    private static let listKey = "paired-servers"
    private static let service = "com.yvescomputer.klein.ios.token"

    private(set) var servers: [PairedServer]

    private init() {
        if let data = UserDefaults.standard.data(forKey: Self.listKey),
           let parsed = try? JSONDecoder().decode([PairedServer].self, from: data) {
            servers = parsed
        } else {
            servers = []
        }
        migrateLegacyTokens()
    }

    /// Stores the pairing; throws when the token can't be written to the
    /// Keychain, so pairing fails visibly instead of degrading to plain prefs.
    ///
    /// A computer is recognized by its pinned certificate before its address:
    /// the address moves with DHCP or a busy port, the certificate doesn't.
    /// Re-pairing updates that entry in place (an address match still wins
    /// when no certificate does, so a computer with a new one recovers) and
    /// folds older entries for the same computer into it. Folding never takes
    /// an entry pinned to another certificate: that's another computer that
    /// had this address on some other network.
    @discardableResult
    func add(_ pairing: Pairing) throws -> PairedServer {
        let sameComputer = { (server: PairedServer) -> Bool in
            if let pinned = server.fingerprint, let fingerprint = pairing.fingerprint { return pinned == fingerprint }
            return server.url == pairing.url
        }
        let existing = servers.first { pairing.fingerprint != nil && $0.fingerprint == pairing.fingerprint }
            ?? servers.first { $0.url == pairing.url }
        if let existing {
            try saveToken(pairing.token, for: existing.id)
            var updated = existing
            updated.name = pairing.name
            updated.url = pairing.url
            updated.fingerprint = pairing.fingerprint
            for duplicate in servers where duplicate.id != existing.id && sameComputer(duplicate) {
                deleteToken(for: duplicate.id)
            }
            servers = servers.compactMap { server -> PairedServer? in
                if server.id == existing.id { return updated }
                return sameComputer(server) ? nil : server
            }
            persist()
            return updated
        }
        let server = PairedServer(id: UUID(), name: pairing.name, url: pairing.url, fingerprint: pairing.fingerprint)
        try saveToken(pairing.token, for: server.id)
        servers.append(server)
        persist()
        return server
    }

    func remove(_ id: UUID) {
        servers.removeAll { $0.id == id }
        deleteToken(for: id)
        persist()
    }

    func token(for id: UUID) -> String {
        var query = keychainQuery(for: id)
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: AnyObject?
        if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
           let data = result as? Data,
           let token = String(data: data, encoding: .utf8) {
            return token
        }
        // Read-only: a legacy token whose migration couldn't complete yet.
        return UserDefaults.standard.string(forKey: legacyKey(for: id)) ?? ""
    }

    private func persist() {
        UserDefaults.standard.set(try? JSONEncoder().encode(servers), forKey: Self.listKey)
    }

    private func saveToken(_ token: String, for id: UUID) throws {
        let data = Data(token.utf8)
        var query = keychainQuery(for: id)
        query[kSecValueData as String] = data
        query[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlock
        var status = SecItemAdd(query as CFDictionary, nil)
        if status == errSecDuplicateItem {
            let attributes: [String: Any] = [
                kSecValueData as String: data,
                kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlock,
            ]
            status = SecItemUpdate(keychainQuery(for: id) as CFDictionary, attributes as CFDictionary)
        }
        guard status == errSecSuccess else { throw StoreError.keychain(status) }
        UserDefaults.standard.removeObject(forKey: legacyKey(for: id))
    }

    private func deleteToken(for id: UUID) {
        SecItemDelete(keychainQuery(for: id) as CFDictionary)
        UserDefaults.standard.removeObject(forKey: legacyKey(for: id))
    }

    /// Older builds fell back to UserDefaults when SecItemAdd failed. Move any
    /// such token into the Keychain once; it's only dropped from UserDefaults
    /// after the Keychain write succeeds (saveToken removes it).
    private func migrateLegacyTokens() {
        for server in servers {
            guard let legacy = UserDefaults.standard.string(forKey: legacyKey(for: server.id)) else { continue }
            if legacy.isEmpty {
                UserDefaults.standard.removeObject(forKey: legacyKey(for: server.id))
                continue
            }
            try? saveToken(legacy, for: server.id)
        }
    }

    private func legacyKey(for id: UUID) -> String {
        "token-\(id.uuidString)"
    }

    private func keychainQuery(for id: UUID) -> [String: Any] {
        [
            kSecClass as String: kSecClassGenericPassword,
            kSecAttrService as String: Self.service,
            kSecAttrAccount as String: id.uuidString,
        ]
    }
}
