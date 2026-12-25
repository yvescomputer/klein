import CoreText
import ImageIO
import Observation
import SwiftUI
import UIKit

// MARK: - settings and library

/// The ASCII background, as on the desktop app: one image redrawn as text
/// behind the home screen, threads and the new-thread sheet. Settings live in
/// UserDefaults; the image in use and starred images live in Application
/// Support, so a background survives relaunches without the network.
@MainActor
@Observable
final class BackdropStore {
    static let shared = BackdropStore()

    enum Style: String, CaseIterable, Identifiable {
        case color, mono
        var id: String { rawValue }
        var label: String { self == .color ? "Colour" : "Mono" }
    }

    enum Density: String, CaseIterable, Identifiable {
        case fine, medium, coarse
        var id: String { rawValue }
        var label: String { rawValue.capitalized }
        /// Same character sizes as the desktop app.
        var fontSize: CGFloat {
            switch self {
            case .fine: return 8
            case .medium: return 11
            case .coarse: return 15
            }
        }
    }

    struct Saved: Codable, Identifiable, Hashable {
        let id: String
        /// Wallhaven page, for wallpapers starred from search.
        var pageURL: String?
    }

    var style: Style {
        didSet { defaults.set(style.rawValue, forKey: "backdrop-style") }
    }
    var density: Density {
        didSet { defaults.set(density.rawValue, forKey: "backdrop-density") }
    }
    /// Layer opacity, 0.05–1.
    var strength: Double {
        didSet { defaults.set(strength, forKey: "backdrop-strength") }
    }
    /// Id of the image in use (`wh-…` or `photo-…`); nil for no background.
    private(set) var currentId: String?
    private(set) var image: UIImage?
    /// Bumped whenever `image` changes, so renders keyed on it redraw.
    private(set) var imageVersion = 0
    private(set) var saved: [Saved] = []

    @ObservationIgnored private let defaults = UserDefaults.standard
    @ObservationIgnored private let directory: URL
    @ObservationIgnored private let renderCache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 4
        cache.totalCostLimit = 64 * 1024 * 1024
        return cache
    }()
    @ObservationIgnored private let thumbCache: NSCache<NSString, UIImage> = {
        let cache = NSCache<NSString, UIImage>()
        cache.countLimit = 80
        cache.totalCostLimit = 24 * 1024 * 1024
        return cache
    }()
    @ObservationIgnored private var inflight: [RenderKey: Task<UIImage?, Never>] = [:]

    private init() {
        style = Style(rawValue: defaults.string(forKey: "backdrop-style") ?? "") ?? .color
        density = Density(rawValue: defaults.string(forKey: "backdrop-density") ?? "") ?? .medium
        let storedStrength = defaults.object(forKey: "backdrop-strength") as? Double
        strength = min(1, max(0.05, storedStrength ?? 0.4))
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        directory = support.appendingPathComponent("Backdrops", isDirectory: true)
        try? FileManager.default.createDirectory(
            at: directory.appendingPathComponent("saved", isDirectory: true),
            withIntermediateDirectories: true
        )
        if let data = try? Data(contentsOf: directory.appendingPathComponent("saved.json")),
           let list = try? JSONDecoder().decode([Saved].self, from: data) {
            saved = list
        }
        if let id = defaults.string(forKey: "backdrop-current") {
            currentId = id
            let file = currentFile
            // Load and decode the saved backdrop off the main thread so cold launch never stalls.
            Task.detached(priority: .userInitiated) { [weak self] in
                guard let data = try? Data(contentsOf: file),
                      let decoded = BackdropStore.downsample(data, maxSide: 1600) ?? UIImage(data: data)
                else { return }
                await MainActor.run {
                    guard let self, self.currentId == id, self.image == nil else { return }
                    self.image = decoded
                    self.imageVersion += 1
                }
            }
        }
    }

    private var currentFile: URL { directory.appendingPathComponent("current.jpg") }
    private func savedFile(_ id: String) -> URL { directory.appendingPathComponent("saved/\(id).jpg") }
    private func thumbFile(_ id: String) -> URL { directory.appendingPathComponent("saved/\(id)-thumb.jpg") }

    /// Use image bytes as the background. Big images are scaled down and
    /// re-encoded first: the renderer samples one pixel per character anyway.
    /// Decoding a 4K wallpaper takes a while, so that happens off the main thread.
    func use(_ data: Data, id: String) async throws {
        let file = currentFile
        let prepared = try await Task.detached(priority: .userInitiated) {
            guard let prepared = BackdropStore.prepare(data: data, maxSide: 1600),
                  let jpeg = prepared.jpegData(compressionQuality: 0.88)
            else { throw BackdropError.unreadable }
            try jpeg.write(to: file, options: .atomic)
            return prepared
        }.value
        defaults.set(id, forKey: "backdrop-current")
        currentId = id
        image = prepared
        imageVersion += 1
        renderCache.removeAllObjects()
    }

    func useSaved(_ entry: Saved) async throws {
        let file = savedFile(entry.id)
        let data = try await Task.detached(priority: .userInitiated) { try Data(contentsOf: file) }.value
        try await use(data, id: entry.id)
    }

    func clear() {
        try? FileManager.default.removeItem(at: currentFile)
        defaults.removeObject(forKey: "backdrop-current")
        currentId = nil
        image = nil
        imageVersion += 1
        renderCache.removeAllObjects()
    }

    func isSaved(_ id: String) -> Bool { saved.contains { $0.id == id } }

    /// Keep an image in Saved (no-op when it already is).
    func save(_ data: Data, id: String, pageURL: String? = nil) async throws {
        guard !isSaved(id) else { return }
        let fullTarget = savedFile(id)
        let thumbTarget = thumbFile(id)
        let thumb = try await Task.detached(priority: .userInitiated) {
            guard let full = BackdropStore.prepare(data: data, maxSide: 1600),
                  let thumb = BackdropStore.prepare(data: data, maxSide: 360),
                  let fullJPEG = full.jpegData(compressionQuality: 0.88),
                  let thumbJPEG = thumb.jpegData(compressionQuality: 0.8)
            else { throw BackdropError.unreadable }
            try fullJPEG.write(to: fullTarget, options: .atomic)
            try thumbJPEG.write(to: thumbTarget, options: .atomic)
            return thumb
        }.value
        let cost = Int(thumb.size.width * thumb.size.height * thumb.scale * thumb.scale * 4)
        thumbCache.setObject(thumb, forKey: id as NSString, cost: max(1, cost))
        // Starred twice while the first one was being written.
        guard !isSaved(id) else { return }
        saved.insert(Saved(id: id, pageURL: pageURL), at: 0)
        persistSaved()
    }

    func unsave(_ id: String) {
        try? FileManager.default.removeItem(at: savedFile(id))
        try? FileManager.default.removeItem(at: thumbFile(id))
        thumbCache.removeObject(forKey: id as NSString)
        saved.removeAll { $0.id == id }
        persistSaved()
    }

    func thumbnail(_ id: String) -> UIImage? {
        let key = id as NSString
        if let cached = thumbCache.object(forKey: key) { return cached }
        guard let loaded = UIImage(contentsOfFile: thumbFile(id).path) else { return nil }
        let cost = Int(loaded.size.width * loaded.size.height * loaded.scale * loaded.scale * 4)
        thumbCache.setObject(loaded, forKey: key, cost: max(1, cost))
        return loaded
    }

    private func persistSaved() {
        if let data = try? JSONEncoder().encode(saved) {
            try? data.write(to: directory.appendingPathComponent("saved.json"), options: .atomic)
        }
    }

    /// Downsamples directly from encoded image bytes via ImageIO so 4K/8K
    /// wallpapers never allocate a full-size bitmap in memory, and bakes in
    /// EXIF orientation automatically.
    nonisolated private static func downsample(_ data: Data, maxSide: Int) -> UIImage? {
        let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary) else {
            return nil
        }
        let props = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]
        let pixelWidth = props?[kCGImagePropertyPixelWidth] as? Int ?? maxSide
        let pixelHeight = props?[kCGImagePropertyPixelHeight] as? Int ?? maxSide
        let targetMax = max(1, min(maxSide, max(pixelWidth, pixelHeight)))
        let thumbOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: targetMax,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary) else {
            return nil
        }
        return UIImage(cgImage: cgImage, scale: 1, orientation: .up)
    }

    nonisolated private static func prepare(data: Data, maxSide: CGFloat) -> UIImage? {
        if let downsampled = downsample(data, maxSide: Int(maxSide)) {
            return downsampled
        }
        guard let source = UIImage(data: data) else { return nil }
        return prepare(source, maxSide: maxSide)
    }

    /// Redraws upright at most `maxSide` points: also bakes in the photo's EXIF orientation.
    nonisolated private static func prepare(_ image: UIImage, maxSide: CGFloat) -> UIImage? {
        let longest = max(image.size.width, image.size.height)
        guard longest > 0 else { return nil }
        let scale = min(1, maxSide / longest)
        let size = CGSize(width: (image.size.width * scale).rounded(), height: (image.size.height * scale).rounded())
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        return UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
    }

    // MARK: rendering

    struct RenderKey: Hashable {
        let width: Int
        let height: Int
        let scale: CGFloat
        let style: Style
        let density: Density
        let dark: Bool
        let version: Int

        var cacheKey: NSString {
            "\(width)x\(height)@\(Int((scale * 10).rounded()))-\(style.rawValue)-\(density.rawValue)-\(dark ? 1 : 0)-\(version)" as NSString
        }
    }

    func renderKey(size: CGSize, scale: CGFloat, dark: Bool) -> RenderKey {
        RenderKey(
            width: Int(size.width.rounded()),
            height: Int(size.height.rounded()),
            scale: scale,
            style: style,
            density: density,
            dark: dark,
            version: imageVersion
        )
    }

    /// The finished render for a key, if there is one: a screen pushed or
    /// presented draws it on its first frame instead of fading it in.
    func cachedRender(_ key: RenderKey) -> UIImage? {
        renderCache.object(forKey: key.cacheKey)
    }

    /// The ASCII image for a key; screens of the same size share one render.
    func render(_ key: RenderKey) async -> UIImage? {
        if let done = renderCache.object(forKey: key.cacheKey) { return done }
        if let running = inflight[key] { return await running.value }
        guard let image, key.width > 0, key.height > 0 else { return nil }
        let task = Task.detached(priority: .userInitiated) {
            AsciiRenderer.draw(image, key: key)
        }
        inflight[key] = task
        let result = await task.value
        inflight[key] = nil
        if let result, key.version == imageVersion {
            let byteCost = Int(Double(key.width * key.height) * Double(key.scale * key.scale) * 4)
            renderCache.setObject(result, forKey: key.cacheKey, cost: max(1, byteCost))
        }
        return result
    }
}

enum BackdropError: LocalizedError {
    case unreadable

    var errorDescription: String? { "That image couldn't be read." }
}

// MARK: - renderer

/// Port of the desktop renderer (apps/klein/src/renderer/backdrop.tsx): one
/// sampled pixel per character cell, contrast stretched between the 2nd and
/// 98th percentile, brightness picking a glyph from the ramp.
enum AsciiRenderer {
    /// Sparse to dense: a cell's brightness picks how much ink it gets.
    static let ramp = Array(" .,:;-~=+*ox%#@")

    static func draw(_ image: UIImage, key: BackdropStore.RenderKey) -> UIImage? {
        guard let source = image.cgImage else { return nil }
        let width = CGFloat(key.width)
        let height = CGFloat(key.height)
        let fontSize = key.density.fontSize
        let cellWidth = fontSize * 0.62
        let cellHeight = fontSize * 1.18
        let cols = Int((width / cellWidth).rounded(.up))
        let rows = Int((height / cellHeight).rounded(.up))
        guard cols > 0, rows > 0 else { return nil }

        // Downsample to one pixel per cell, cropped to cover the area like `background-size: cover`.
        var pixels = [UInt8](repeating: 0, count: cols * rows * 4)
        let sampled = pixels.withUnsafeMutableBytes { buffer -> Bool in
            guard let context = CGContext(
                data: buffer.baseAddress,
                width: cols,
                height: rows,
                bitsPerComponent: 8,
                bytesPerRow: cols * 4,
                space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            ) else { return false }
            context.interpolationQuality = .high
            let imageWidth = CGFloat(source.width)
            let imageHeight = CGFloat(source.height)
            let scale = max(CGFloat(cols) * cellWidth / imageWidth, CGFloat(rows) * cellHeight / imageHeight)
            let drawWidth = imageWidth * scale / cellWidth
            let drawHeight = imageHeight * scale / cellHeight
            context.draw(
                source,
                in: CGRect(
                    x: (CGFloat(cols) - drawWidth) / 2,
                    y: (CGFloat(rows) - drawHeight) / 2,
                    width: drawWidth,
                    height: drawHeight
                )
            )
            return true
        }
        guard sampled else { return nil }

        // Stretch contrast between the 2nd and 98th percentile so dim images still read.
        let total = cols * rows
        var luma = [Float](repeating: 0, count: total)
        var histogram = [Int](repeating: 0, count: 256)
        for cell in 0..<total {
            let at = cell * 4
            let value = 0.2126 * Float(pixels[at]) + 0.7152 * Float(pixels[at + 1]) + 0.0722 * Float(pixels[at + 2])
            luma[cell] = value
            histogram[min(255, Int(value))] += 1
        }
        let low = Float(percentile(histogram, total: total, share: 0.02))
        let span = max(1, Float(percentile(histogram, total: total, share: 0.98)) - low)

        let fontData = Self.cachedFont(for: key.density)
        let font = fontData.font
        let glyphs = fontData.glyphs
        let ascent = fontData.ascent
        let foreground: (CGFloat, CGFloat, CGFloat) = key.dark ? (0.925, 0.925, 0.925) : (0.086, 0.086, 0.086)
        let rampMax = Float(ramp.count - 1)

        let format = UIGraphicsImageRendererFormat()
        format.scale = key.scale
        format.opaque = false
        return UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { rendererContext in
            let context = rendererContext.cgContext
            // UIKit's context is y-down; glyphs are drawn y-up.
            context.textMatrix = CGAffineTransform(scaleX: 1, y: -1)
            if key.style == .mono {
                // Batch all cells sharing each ramp level into 15 CoreText draw calls
                // instead of thousands of single-glyph calls.
                var bucketGlyphs = [[CGGlyph]](repeating: [], count: ramp.count)
                var bucketPositions = [[CGPoint]](repeating: [], count: ramp.count)
                for row in 0..<rows {
                    let y = CGFloat(row) * cellHeight + ascent
                    let rowOffset = row * cols
                    for col in 0..<cols {
                        let cell = rowOffset + col
                        let level = min(1, max(0, (luma[cell] - low) / span))
                        let ink = key.dark ? level : 1 - level
                        let index = Int((ink * rampMax).rounded())
                        if index == 0 { continue }
                        bucketGlyphs[index].append(glyphs[index])
                        bucketPositions[index].append(CGPoint(x: CGFloat(col) * cellWidth, y: y))
                    }
                }
                for index in 1..<ramp.count {
                    let count = bucketGlyphs[index].count
                    guard count > 0 else { continue }
                    let ink = Float(index) / rampMax
                    let alpha = CGFloat(0.3 + 0.7 * ink)
                    context.setFillColor(red: foreground.0, green: foreground.1, blue: foreground.2, alpha: alpha)
                    bucketGlyphs[index].withUnsafeBufferPointer { gBuf in
                        bucketPositions[index].withUnsafeBufferPointer { pBuf in
                            CTFontDrawGlyphs(font, gBuf.baseAddress!, pBuf.baseAddress!, count, context)
                        }
                    }
                }
            } else {
                var runGlyphs: [CGGlyph] = []
                var runPositions: [CGPoint] = []
                runGlyphs.reserveCapacity(64)
                runPositions.reserveCapacity(64)
                var currentColorKey: UInt32 = 0
                var hasColor = false

                func flushRun() {
                    let count = runGlyphs.count
                    guard count > 0 else { return }
                    runGlyphs.withUnsafeBufferPointer { gBuf in
                        runPositions.withUnsafeBufferPointer { pBuf in
                            CTFontDrawGlyphs(font, gBuf.baseAddress!, pBuf.baseAddress!, count, context)
                        }
                    }
                    runGlyphs.removeAll(keepingCapacity: true)
                    runPositions.removeAll(keepingCapacity: true)
                }

                for row in 0..<rows {
                    let y = CGFloat(row) * cellHeight + ascent
                    let rowOffset = row * cols
                    for col in 0..<cols {
                        let cell = rowOffset + col
                        let level = min(1, max(0, (luma[cell] - low) / span))
                        let ink = key.dark ? level : 1 - level
                        let index = Int((ink * rampMax).rounded())
                        if index == 0 { continue }
                        let alpha = CGFloat(0.3 + 0.7 * ink)
                        let at = cell * 4
                        var red = CGFloat(pixels[at])
                        var green = CGFloat(pixels[at + 1])
                        var blue = CGFloat(pixels[at + 2])
                        if key.dark {
                            // Lift dark colours halfway to full brightness so hue survives the dimming.
                            let peak = max(red, green, blue, 1)
                            let lift = 0.5 + (0.5 * 255) / peak
                            red = min(255, red * lift)
                            green = min(255, green * lift)
                            blue = min(255, blue * lift)
                        } else {
                            red *= 0.6
                            green *= 0.6
                            blue *= 0.6
                        }
                        let r8 = UInt32(red.rounded()) & 0xFF
                        let g8 = UInt32(green.rounded()) & 0xFF
                        let b8 = UInt32(blue.rounded()) & 0xFF
                        let a8 = UInt32((alpha * 255).rounded()) & 0xFF
                        let colorKey = (r8 << 24) | (g8 << 16) | (b8 << 8) | a8
                        if !hasColor || colorKey != currentColorKey {
                            flushRun()
                            currentColorKey = colorKey
                            hasColor = true
                            context.setFillColor(red: red / 255, green: green / 255, blue: blue / 255, alpha: alpha)
                        }
                        runGlyphs.append(glyphs[index])
                        runPositions.append(CGPoint(x: CGFloat(col) * cellWidth, y: y))
                    }
                }
                flushRun()
            }
        }
    }

    private struct CachedFont {
        let font: CTFont
        let glyphs: [CGGlyph]
        let ascent: CGFloat
    }

    private static let fontCacheLock = NSLock()
    private static var fontCache: [BackdropStore.Density: CachedFont] = [:]

    private static func cachedFont(for density: BackdropStore.Density) -> CachedFont {
        fontCacheLock.lock()
        if let existing = fontCache[density] {
            fontCacheLock.unlock()
            return existing
        }
        fontCacheLock.unlock()

        let font = CTFontCreateWithName("OutremerMono-Regular" as CFString, density.fontSize, nil)
        var glyphs = [CGGlyph](repeating: 0, count: ramp.count)
        let characters = ramp.map { UniChar($0.unicodeScalars.first!.value) }
        CTFontGetGlyphsForCharacters(font, characters, &glyphs, ramp.count)
        let entry = CachedFont(font: font, glyphs: glyphs, ascent: CTFontGetAscent(font))

        fontCacheLock.lock()
        fontCache[density] = entry
        fontCacheLock.unlock()
        return entry
    }

    /// Brightness value below which `share` of the cells fall.
    private static func percentile(_ histogram: [Int], total: Int, share: Double) -> Int {
        let target = Double(total) * share
        var seen = 0
        for (value, count) in histogram.enumerated() {
            seen += count
            if Double(seen) >= target { return value }
        }
        return histogram.count - 1
    }
}

// MARK: - view

/// The screen background: the plain screen colour with the ASCII image over
/// it, fading out toward every edge so it sinks into the screen.
@MainActor
struct BackdropLayer: View {
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.displayScale) private var displayScale
    @State private var rendered: UIImage?
    var ground: Color = Theme.screen
    private let store = BackdropStore.shared

    var body: some View {
        GeometryReader { proxy in
            let key = store.renderKey(size: proxy.size, scale: displayScale, dark: colorScheme == .dark)
            // A render the store already has shows at once; only a new
            // one (another picture, style or size) fades in.
            let shown = store.cachedRender(key) ?? rendered
            ZStack {
                ground
                if let shown, store.image != nil {
                    Image(uiImage: shown)
                        .resizable()
                        .frame(width: proxy.size.width, height: proxy.size.height)
                        .opacity(store.strength)
                        .mask(edgeFade)
                        .transition(.opacity)
                }
            }
            .task(id: key) {
                if let cached = store.cachedRender(key) {
                    rendered = cached
                    return
                }
                let next = await store.render(key)
                withAnimation(.easeOut(duration: 0.4)) { rendered = next }
            }
        }
        .ignoresSafeArea()
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var edgeFade: some View {
        let horizontal = LinearGradient(
            stops: [
                .init(color: .clear, location: 0),
                .init(color: .black, location: 0.14),
                .init(color: .black, location: 0.86),
                .init(color: .clear, location: 1),
            ],
            startPoint: .leading,
            endPoint: .trailing
        )
        let vertical = LinearGradient(
            stops: [
                .init(color: .clear, location: 0),
                .init(color: .black, location: 0.14),
                .init(color: .black, location: 0.86),
                .init(color: .clear, location: 1),
            ],
            startPoint: .top,
            endPoint: .bottom
        )
        return horizontal.mask(vertical)
    }
}

// MARK: - wallhaven

/// wallhaven.cc search, as the desktop picker uses it: SFW only, no API key.
enum Wallhaven {
    enum Sorting: String, CaseIterable, Identifiable {
        case toplist, date_added, random, views, favorites, relevance
        var id: String { rawValue }
        var label: String {
            switch self {
            case .toplist: return "Top"
            case .date_added: return "Latest"
            case .random: return "Random"
            case .views: return "Most Viewed"
            case .favorites: return "Most Favourited"
            case .relevance: return "Relevance"
            }
        }
    }

    struct Wallpaper: Decodable, Identifiable, Hashable {
        let id: String
        let url: String
        let path: String
        let resolution: String
        let thumbs: Thumbs

        struct Thumbs: Decodable, Hashable {
            let small: String
            let large: String
        }

        var entryId: String { "wh-" + id.lowercased().filter { $0.isLetter || $0.isNumber } }
    }

    struct Page: Decodable {
        let data: [Wallpaper]
        let meta: Meta

        struct Meta: Decodable {
            let current_page: Int
            let last_page: Int
            var seed: String?
        }
    }

    private static let imageHosts: Set<String> = ["w.wallhaven.cc", "th.wallhaven.cc"]

    static func search(query: String, sorting: Sorting, page: Int, portrait: Bool, seed: String?) async throws -> Page {
        var components = URLComponents(string: "https://wallhaven.cc/api/v1/search")!
        let words = query.trimmingCharacters(in: .whitespaces)
        var items = [
            URLQueryItem(name: "q", value: words.isEmpty ? "landscape" : words),
            // Landscapes until something is searched for; a search covers everything.
            URLQueryItem(name: "categories", value: words.isEmpty ? "100" : "111"),
            URLQueryItem(name: "purity", value: "100"),
            URLQueryItem(name: "sorting", value: sorting.rawValue),
            URLQueryItem(name: "order", value: "desc"),
            URLQueryItem(name: "page", value: String(max(1, page))),
        ]
        if sorting == .toplist { items.append(URLQueryItem(name: "topRange", value: "1y")) }
        if sorting == .random, let seed { items.append(URLQueryItem(name: "seed", value: seed)) }
        if portrait { items.append(URLQueryItem(name: "ratios", value: "portrait")) }
        components.queryItems = items
        var request = URLRequest(url: components.url!)
        request.timeoutInterval = 20
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if status == 429 { throw WallhavenError("Wallhaven is rate limiting searches. Try again in a minute.") }
        guard status == 200 else { throw WallhavenError("Wallhaven answered \(status).") }
        return try JSONDecoder().decode(Page.self, from: data)
    }

    static func download(_ urlString: String) async throws -> Data {
        guard let url = URL(string: urlString), url.scheme == "https", let host = url.host, imageHosts.contains(host) else {
            throw WallhavenError("Not a wallhaven image.")
        }
        var request = URLRequest(url: url)
        request.timeoutInterval = 60
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard status == 200 else { throw WallhavenError("Wallhaven answered \(status).") }
        guard data.count <= 40 * 1024 * 1024 else { throw WallhavenError("That image is too large.") }
        return data
    }
}

struct WallhavenError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}
