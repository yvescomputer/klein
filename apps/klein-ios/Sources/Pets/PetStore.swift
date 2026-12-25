import Foundation
import ImageIO
import Observation
import UIKit

/// What a pet can be doing: one row of a Codex sheet each, in the sheet's
/// order. The same states and timings as the desktop app (shared/pets.ts).
enum PetState: Int, CaseIterable {
    case idle, runningRight, runningLeft, waving, jumping, failed, waiting, running, review

    /// How long each frame shows, in seconds; the frame count is its length.
    var durations: [Double] {
        func each(_ count: Int, _ ms: Double, _ last: Double) -> [Double] {
            Array(repeating: ms / 1000, count: count - 1) + [last / 1000]
        }
        switch self {
        case .idle: return [0.28, 0.11, 0.11, 0.14, 0.14, 0.32]
        case .runningRight, .runningLeft: return each(8, 120, 220)
        case .waving: return each(4, 140, 280)
        case .jumping: return each(5, 140, 280)
        case .failed: return each(8, 140, 240)
        case .waiting: return each(6, 150, 260)
        case .running: return each(6, 120, 220)
        case .review: return each(6, 150, 280)
        }
    }

    var length: Double { durations.reduce(0, +) }

    /// The frame showing `elapsed` seconds in; a state played once holds its last.
    func frame(at elapsed: Double, loop: Bool = true) -> Int {
        var t = max(0, elapsed)
        if loop { t = t.truncatingRemainder(dividingBy: length) } else if t >= length { return durations.count - 1 }
        for (index, duration) in durations.enumerated() {
            t -= duration
            if t < 0 { return index }
        }
        return durations.count - 1
    }
}

/// What a chat is doing, as far as its pet cares (desktop's ChatActivity).
enum PetActivity: Equatable {
    /// No chat: a page waiting for one.
    case resting
    case idle
    case running
    case waiting
    case done
    case failed

    var state: PetState {
        switch self {
        case .resting, .idle: return .idle
        case .running: return .running
        case .waiting: return .waiting
        case .done: return .review
        case .failed: return .failed
        }
    }
}

struct Pet: Identifiable, Hashable {
    enum Look: Hashable {
        /// Klein's own, drawn by the app in the theme's colour.
        case cat
        /// A Codex pet: `pet.json` and a sprite sheet in its folder.
        case sheet(URL, version: Int)
    }

    /// `builtin:<name>`, `local:<folder>`, or `desktop:<the computer's id>`.
    let id: String
    let name: String
    let description: String
    let look: Look

    var isBuiltin: Bool { id.hasPrefix("builtin:") }
    var isDesktop: Bool { id.hasPrefix("desktop:") }

    static let minou = Pet(
        id: "builtin:minou",
        name: "Minou",
        description: "A cat in the theme's colour, with the eyes of Klein's mark.",
        look: .cat
    )
}

/// The pets on this phone: Minou, built in; the paired computer's, mirrored
/// from the desktop app (sheets kept in Application Support/DesktopPets so
/// they show offline); and Codex pets imported from Files (a pet's folder,
/// a zip of one as codex-pets.net hands them out, or a bare sprite sheet),
/// in Application Support/Pets, laid out as Codex lays them out.
///
/// By default the composer shows the pet the computer shows; picking one
/// here stops that.
@MainActor
@Observable
final class PetStore {
    static let shared = PetStore()

    enum Size: String, CaseIterable, Identifiable {
        case small, medium, large
        var id: String { rawValue }
        var label: String { rawValue.capitalized }
        /// Points tall on the composer; a cell is 192 by 208.
        var height: CGFloat {
            switch self {
            case .small: return 40
            case .medium: return 54
            case .large: return 72
            }
        }
    }

    enum Visibility: String, CaseIterable, Identifiable {
        case always, busy
        var id: String { rawValue }
        var label: String { self == .always ? "Always" : "While Working" }
    }

    private(set) var pets: [Pet] = [.minou]
    /// The pet picked here; "" for none.
    private(set) var selectedId: String {
        didSet { defaults.set(selectedId, forKey: "pet") }
    }
    /// Show the computer's pet, whichever it is.
    var followsDesktop: Bool {
        didSet { defaults.set(followsDesktop, forKey: "pet-follows-desktop") }
    }
    /// The paired computer's name, once it has shared its pets.
    private(set) var desktopComputer: String?
    /// The computer's pet, as an id here; "" when it shows none.
    private(set) var desktopPetId: String?
    /// The computer's pets whose sheets are still on their way.
    private(set) var fetching = 0
    /// Bumped whenever an off-main-thread sprite sheet decode finishes.
    private(set) var sheetLoadVersion = 0
    var size: Size {
        didSet { defaults.set(size.rawValue, forKey: "pet-size") }
    }
    var visibility: Visibility {
        didSet { defaults.set(visibility.rawValue, forKey: "pet-visibility") }
    }

    /// The pet on the composer.
    var selected: Pet? {
        if followsDesktop, let desktopPetId {
            if desktopPetId.isEmpty { return nil }
            // Until its sheet arrives, the one picked here stands in.
            if let pet = pets.first(where: { $0.id == desktopPetId }) { return pet }
        }
        return pets.first { $0.id == selectedId }
    }

    /// Picks a pet here ("" for none), which stops following the computer.
    func choose(_ id: String) {
        selectedId = id
        followsDesktop = false
    }

    @ObservationIgnored private let defaults = UserDefaults.standard
    @ObservationIgnored private let folder: URL
    @ObservationIgnored private let desktopFolder: URL
    /// The computer's pets as last heard, newest list first.
    @ObservationIgnored private var desktopPets: [AppearanceInfo.PetInfo] = []
    @ObservationIgnored private var adopted: AppearanceInfo?
    @ObservationIgnored private let sheetCache: NSCache<NSString, SpriteSheet> = {
        let cache = NSCache<NSString, SpriteSheet>()
        cache.countLimit = 12
        cache.totalCostLimit = 64 * 1024 * 1024
        return cache
    }()
    @ObservationIgnored private var loadingSheets: Set<String> = []

    static let cellWidth: CGFloat = 192
    static let cellHeight: CGFloat = 208

    private init() {
        let picked = defaults.string(forKey: "pet")
        // The pet that was built in before.
        selectedId = picked == nil || picked == "builtin:blot" ? Pet.minou.id : picked!
        followsDesktop = defaults.object(forKey: "pet-follows-desktop") as? Bool ?? true
        size = Size(rawValue: defaults.string(forKey: "pet-size") ?? "") ?? .medium
        visibility = Visibility(rawValue: defaults.string(forKey: "pet-visibility") ?? "") ?? .always
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        folder = support.appendingPathComponent("Pets", isDirectory: true)
        desktopFolder = support.appendingPathComponent("DesktopPets", isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: desktopFolder, withIntermediateDirectories: true)
        if let data = defaults.data(forKey: "pet-desktop"),
           let cached = try? JSONDecoder().decode(CachedDesktop.self, from: data) {
            desktopComputer = cached.computer
            desktopPets = cached.pets
            desktopPetId = cached.pet.isEmpty ? "" : "desktop:\(cached.pet)"
        }
        reload()
    }

    // MARK: the computer's pets

    private struct CachedDesktop: Codable {
        let computer: String
        let pets: [AppearanceInfo.PetInfo]
        let pet: String
    }

    /// What a mirrored sheet was copied from, so a redrawn one is fetched again.
    private struct DesktopMeta: Codable {
        let updatedAt: Double
    }

    /// The most of the computer's pets kept here.
    private static let desktopLimit = 40

    /// Mirrors the computer's pets: lists them, fetches sheets this phone
    /// doesn't have (or has an older copy of), and drops pets it no longer has.
    func adopt(_ info: AppearanceInfo, computer: String, fetch: @escaping @Sendable (String) async throws -> Data) async {
        guard info != adopted || computer != desktopComputer else { return }
        desktopComputer = computer
        desktopPets = Array(info.pets.prefix(Self.desktopLimit))
        desktopPetId = info.pet.isEmpty ? "" : "desktop:\(info.pet)"
        if let data = try? JSONEncoder().encode(CachedDesktop(computer: computer, pets: desktopPets, pet: info.pet)) {
            defaults.set(data, forKey: "pet-desktop")
        }

        let keep = Set(desktopPets.map { Self.folderName($0.id) })
        for name in (try? FileManager.default.contentsOfDirectory(atPath: desktopFolder.path)) ?? [] where !keep.contains(name) {
            try? FileManager.default.removeItem(at: desktopFolder.appendingPathComponent(name))
        }
        reload()

        // The one on the computer's composer first: it's the one shown.
        let shown = desktopPets.filter { "desktop:\($0.id)" == desktopPetId }
        let order = shown + desktopPets.filter { "desktop:\($0.id)" != desktopPetId }
        let desktopDir = desktopFolder
        let stale: [AppearanceInfo.PetInfo] = await Task.detached(priority: .utility) {
            order.filter { pet in
                let meta = desktopDir.appendingPathComponent(PetStore.folderName(pet.id)).appendingPathComponent("meta.json")
                guard let data = try? Data(contentsOf: meta),
                      let saved = try? JSONDecoder().decode(DesktopMeta.self, from: data) else { return true }
                return saved.updatedAt != pet.updatedAt
            }
        }.value
        guard !stale.isEmpty else {
            adopted = info
            return
        }
        fetching = stale.count
        defer { fetching = 0 }
        var allFetched = true

        // Fetch the shown pet first so it appears immediately, then batch the rest.
        var remaining = stale
        if let first = remaining.first, "desktop:\(first.id)" == desktopPetId {
            remaining.removeFirst()
            if !Task.isCancelled {
                let saved = await fetchAndStore(first, into: desktopDir, fetch: fetch)
                fetching = max(0, fetching - 1)
                if saved {
                    sheetCache.removeObject(forKey: "desktop:\(first.id)" as NSString)
                    reload()
                } else {
                    allFetched = false
                }
            } else {
                allFetched = false
            }
        }

        var nextIndex = 0
        var anyStored = false
        let maxConcurrency = 3
        await withTaskGroup(of: (String, Bool).self) { group in
            for _ in 0..<min(maxConcurrency, remaining.count) {
                guard !Task.isCancelled, nextIndex < remaining.count else { break }
                let pet = remaining[nextIndex]
                nextIndex += 1
                group.addTask {
                    let ok = await Self.fetchAndStoreDetached(pet, into: desktopDir, fetch: fetch)
                    return (pet.id, ok)
                }
            }
            for await (petId, ok) in group {
                fetching = max(0, fetching - 1)
                if ok {
                    sheetCache.removeObject(forKey: "desktop:\(petId)" as NSString)
                    anyStored = true
                } else {
                    allFetched = false
                }
                if !Task.isCancelled, nextIndex < remaining.count {
                    let pet = remaining[nextIndex]
                    nextIndex += 1
                    group.addTask {
                        let ok = await Self.fetchAndStoreDetached(pet, into: desktopDir, fetch: fetch)
                        return (pet.id, ok)
                    }
                }
            }
        }
        if anyStored { reload() }
        if allFetched && !Task.isCancelled {
            adopted = info
        }
    }

    private func fetchAndStore(
        _ pet: AppearanceInfo.PetInfo,
        into desktopDir: URL,
        fetch: @escaping @Sendable (String) async throws -> Data
    ) async -> Bool {
        await Self.fetchAndStoreDetached(pet, into: desktopDir, fetch: fetch)
    }

    /// Fetches one pet sheet and validates + writes it off the main actor.
    private nonisolated static func fetchAndStoreDetached(
        _ pet: AppearanceInfo.PetInfo,
        into desktopDir: URL,
        fetch: @escaping @Sendable (String) async throws -> Data
    ) async -> Bool {
        guard let sheet = try? await fetch(pet.id) else { return false }
        return await Task.detached(priority: .utility) {
            // Fast header check via ImageIO without decoding the full bitmap.
            guard let source = CGImageSourceCreateWithData(sheet as CFData, [kCGImageSourceShouldCache: false] as CFDictionary),
                  CGImageSourceGetCount(source) > 0
            else { return false }
            let target = desktopDir.appendingPathComponent(PetStore.folderName(pet.id), isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
                try sheet.write(to: target.appendingPathComponent("sheet"), options: .atomic)
                try JSONEncoder().encode(DesktopMeta(updatedAt: pet.updatedAt))
                    .write(to: target.appendingPathComponent("meta.json"), options: .atomic)
                return true
            } catch {
                return false
            }
        }.value
    }

    /// A folder name for one of the computer's pet ids (`klein:miku`).
    private nonisolated static func folderName(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: .alphanumerics) ?? "pet"
    }

    // MARK: reading

    func reload() {
        var found: [Pet] = [.minou]
        let names = (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? []
        for name in names.sorted() {
            let path = folder.appendingPathComponent(name, isDirectory: true)
            guard let pet = try? Self.read(folder: path, id: "local:\(name)") else { continue }
            found.append(pet)
        }
        // The computer's, in its order, once their sheets are here.
        for pet in desktopPets {
            let sheet = desktopFolder.appendingPathComponent(Self.folderName(pet.id)).appendingPathComponent("sheet")
            guard FileManager.default.fileExists(atPath: sheet.path) else { continue }
            found.append(Pet(
                id: "desktop:\(pet.id)",
                name: pet.name,
                description: pet.description,
                look: .sheet(sheet, version: pet.version)
            ))
        }
        pets = found
        if let active = selected {
            _ = sheet(for: active)
        }
    }

    private static func read(folder: URL, id: String) throws -> Pet {
        let data = try Data(contentsOf: folder.appendingPathComponent("pet.json"))
        let manifest = try Manifest(data: data)
        return Pet(
            id: id,
            name: manifest.displayName ?? folder.lastPathComponent,
            description: manifest.description,
            look: .sheet(folder.appendingPathComponent(manifest.sheet), version: manifest.version)
        )
    }

    /// A pet's sheet cut into cells, cached under memory pressure and decoded
    /// off the main thread on first access so scrolling PetPicker never stutters.
    func sheet(for pet: Pet) -> SpriteSheet? {
        guard case .sheet(let url, let version) = pet.look else { return nil }
        let key = pet.id as NSString
        if let cached = sheetCache.object(forKey: key) { return cached }
        loadSheetInBackground(id: pet.id, url: url, version: version)
        return nil
    }

    private func loadSheetInBackground(id: String, url: URL, version: Int) {
        guard loadingSheets.insert(id).inserted else { return }
        let rows = version == 2 ? 11 : 9
        Task.detached(priority: .userInitiated) { [weak self] in
            let decoded: SpriteSheet? = {
                let sourceOpts: [CFString: Any] = [kCGImageSourceShouldCache: false]
                let imageOpts: [CFString: Any] = [kCGImageSourceShouldCacheImmediately: true]
                if let source = CGImageSourceCreateWithURL(url as CFURL, sourceOpts as CFDictionary),
                   let cgImage = CGImageSourceCreateImageAtIndex(source, 0, imageOpts as CFDictionary) {
                    return SpriteSheet(image: cgImage, rows: rows)
                }
                guard let image = UIImage(contentsOfFile: url.path)?.cgImage else { return nil }
                return SpriteSheet(image: image, rows: rows)
            }()
            await MainActor.run {
                guard let self else { return }
                self.loadingSheets.remove(id)
                if let decoded {
                    self.sheetCache.setObject(decoded, forKey: id as NSString, cost: decoded.byteCost)
                    self.sheetLoadVersion &+= 1
                }
            }
        }
    }

    // MARK: importing

    struct ImportError: LocalizedError {
        let errorDescription: String?
        init(_ message: String) { errorDescription = message }
    }

    /// Adds the pet at `url`, a security-scoped pick from Files, and selects it.
    @discardableResult
    func importPet(from url: URL) throws -> Pet {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }

        var files: [String: Data] = [:]
        let ext = url.pathExtension.lowercased()
        var isFolder: ObjCBool = false
        FileManager.default.fileExists(atPath: url.path, isDirectory: &isFolder)
        if isFolder.boolValue {
            for name in (try? FileManager.default.contentsOfDirectory(atPath: url.path)) ?? [] {
                let file = url.appendingPathComponent(name)
                if let data = try? Data(contentsOf: file), data.count < 24 * 1024 * 1024 { files[name] = data }
            }
        } else if ext == "zip" {
            let entries = try ZipReader.entries(of: try Data(contentsOf: url))
            // The pet's folder inside the zip: wherever its pet.json is.
            guard let manifestPath = entries.keys.filter({ $0 == "pet.json" || $0.hasSuffix("/pet.json") })
                .min(by: { $0.count < $1.count }) else {
                throw ImportError("There's no pet.json in that zip.")
            }
            let prefix = String(manifestPath.dropLast("pet.json".count))
            for (path, data) in entries where path.hasPrefix(prefix) {
                let name = String(path.dropFirst(prefix.count))
                if !name.contains("/") { files[name] = data }
            }
        } else if ["png", "webp"].contains(ext) {
            // A bare sheet: its height says which version it is.
            let data = try Data(contentsOf: url)
            guard let image = UIImage(data: data)?.cgImage else { throw ImportError("That image can't be read.") }
            // Version 1 is 1536×1872, version 2 1536×2288: split the difference.
            let version = image.height * 1536 >= image.width * 2080 ? 2 : 1
            let name = url.deletingPathExtension().lastPathComponent
            let manifest: [String: Any] = [
                "displayName": Self.title(from: name),
                "spritesheetPath": "spritesheet.\(ext)",
                "spriteVersionNumber": version,
            ]
            files["spritesheet.\(ext)"] = data
            files["pet.json"] = try JSONSerialization.data(withJSONObject: manifest, options: [.prettyPrinted])
        } else {
            throw ImportError("Pick a pet's folder, a .zip of one, or a sprite sheet.")
        }

        guard let manifestData = files["pet.json"] else { throw ImportError("There's no pet.json in it.") }
        let manifest = try Manifest(data: manifestData)
        guard let sheet = files[manifest.sheet] else { throw ImportError("Its sprite sheet (\(manifest.sheet)) is missing.") }
        guard let image = UIImage(data: sheet)?.cgImage else { throw ImportError("Its sprite sheet isn't a PNG or WebP Klein can read.") }
        let rows = manifest.version == 2 ? 11 : 9
        guard image.width * 208 * rows == image.height * 192 * 8 else {
            throw ImportError("The sheet is \(image.width)×\(image.height); version \(manifest.version) sheets are 1536×\(rows * 208).")
        }

        let slug = uniqueFolder(for: manifest.displayName ?? url.deletingPathExtension().lastPathComponent)
        let target = folder.appendingPathComponent(slug, isDirectory: true)
        try FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
        try sheet.write(to: target.appendingPathComponent(manifest.sheet))
        try manifestData.write(to: target.appendingPathComponent("pet.json"))
        reload()
        let id = "local:\(slug)"
        choose(id)
        guard let pet = pets.first(where: { $0.id == id }) else { throw ImportError("The pet didn't save.") }
        return pet
    }

    func remove(_ pet: Pet) {
        guard !pet.isBuiltin, pet.id.hasPrefix("local:") else { return }
        let name = String(pet.id.dropFirst("local:".count))
        try? FileManager.default.removeItem(at: folder.appendingPathComponent(name, isDirectory: true))
        sheetCache.removeObject(forKey: pet.id as NSString)
        if selectedId == pet.id { selectedId = Pet.minou.id }
        reload()
    }

    private func uniqueFolder(for name: String) -> String {
        let base = Self.slug(name)
        var candidate = base
        var index = 2
        while FileManager.default.fileExists(atPath: folder.appendingPathComponent(candidate).path) {
            candidate = "\(base)-\(index)"
            index += 1
        }
        return candidate
    }

    private static func slug(_ name: String) -> String {
        let folded = name.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: nil).lowercased()
        let words = folded.split { !($0.isASCII && ($0.isLetter || $0.isNumber)) }
        let slug = words.joined(separator: "-").prefix(48)
        return slug.isEmpty ? "pet" : String(slug)
    }

    private static func title(from name: String) -> String {
        name.split { $0 == "-" || $0 == "_" || $0 == " " }.map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }

    /// A `pet.json`, read the way Codex reads it: every field optional,
    /// the sheet `spritesheet.webp` unless it says otherwise.
    private struct Manifest {
        let displayName: String?
        let description: String
        let version: Int
        let sheet: String

        init(data: Data) throws {
            guard let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                throw ImportError("pet.json isn't a JSON object.")
            }
            func text(_ key: String) -> String? {
                let trimmed = (value[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
                return trimmed?.isEmpty == false ? trimmed : nil
            }
            displayName = text("displayName")
            description = text("description") ?? ""
            version = (value["spriteVersionNumber"] as? Int) == 2 ? 2 : 1
            let sheet = text("spritesheetPath") ?? "spritesheet.webp"
            guard !sheet.contains("/"), !sheet.contains("\\"), sheet != ".", sheet != ".." else {
                throw ImportError("pet.json: spritesheetPath must be a file in the pet's folder.")
            }
            self.sheet = sheet
        }
    }
}

/// A Codex sheet cut into its cells: eight columns of 192×208.
final class SpriteSheet: @unchecked Sendable {
    private let image: CGImage
    private let rows: Int
    private var cells: [Int: CGImage] = [:]

    var byteCost: Int { max(1, image.width * image.height * 4) }

    init(image: CGImage, rows: Int) {
        self.image = image
        self.rows = rows
    }

    func cell(row: Int, column: Int) -> CGImage? {
        let key = row * 8 + column
        if let cached = cells[key] { return cached }
        let width = CGFloat(image.width) / 8
        let height = CGFloat(image.height) / CGFloat(rows)
        let rect = CGRect(x: CGFloat(column) * width, y: CGFloat(row) * height, width: width, height: height).integral
        guard let cell = image.cropping(to: rect) else { return nil }
        cells[key] = cell
        return cell
    }
}
